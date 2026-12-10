/**
 * Decide **cuándo** se dice cada recordatorio (ADR 0036 §6) y anota qué pasó.
 * No tiene temporizadores: el arranque llama a `tick()` cada pocos segundos.
 *
 * - Lo que vence se dice enseguida si hay algún cliente, salvo que haya un
 *   turno en curso, suene la voz o el dueño tenga un mensaje a medias:
 *   entonces espera al siguiente tic. Sin ningún cliente, pasa a pendientes.
 * - Los pendientes se dicen solo cuando el dueño **llega**: está delante y en
 *   el tic anterior no lo estaba (o es el primer tic). Lo que venció con la
 *   app cerrada pasa a pendientes al arrancar.
 * - En un turno van primero los que vencen, por su hora (§1), y después los
 *   pendientes, lo más importante primero (§6).
 * - Si el texto salió sin nadie delante, queda pendiente con la hora en que
 *   se dijo y se repite a la llegada. Además se pide que salga por las vías
 *   de fuera del chat que su importancia alcance (nota de SE-2): manda el
 *   aviso más importante de los que lleva el turno.
 * - Si el dueño cancela el turno antes del texto, vuelve a pendientes hasta la
 *   próxima llegada. Si lo que llega es otro mensaje suyo, se reintenta en
 *   cuanto la cola se vacía.
 * - Un turno que falla deja sus avisos en pendientes: un fallo que se repite
 *   no abre un turno cada pocos segundos.
 * - Los caducados se borran sin decirse.
 * - Con un modo público puesto (ADR 0037 §6) no se dice ninguno: lo que vence
 *   pasa a pendientes, y quitar el modo cuenta como una llegada. Un turno de
 *   avisos que ese modo cortó deja en pendientes todos los suyos, también el
 *   que ya había dicho: el dueño no llegó a atenderlo.
 *
 * Un tic nunca lanza: un fallo del almacén se anota y se vuelve a mirar en el
 * siguiente. Si lo que falla es anotar el final de un aviso, ese aviso no
 * vuelve a decirse hasta que la anotación entra.
 */

import { noticeImportanceReaches, type Logger, type NoticeImportance } from '@proyecto-shiro/core';
import type { Reminder, ReminderStore } from '@proyecto-shiro/core/node';
import type { NoticeRouter } from '../notices/notice-router.js';
import type { PresenceState } from '../presence/presence-tracker.js';
import type { ReminderDelivery, ReminderTurn, ReminderTurnResult } from './reminder-turn.js';
import { discreetReminderText } from './reminder-turn-context.js';

/** Cuántos avisos caben en un turno. */
export const REMINDER_BATCH_MAX = 10;

export interface ReminderRunnerOptions {
  store: Pick<ReminderStore, 'due' | 'pending' | 'markPending' | 'remove' | 'get' | 'purgeExpired'>;
  presence: () => PresenceState;
  clientCount: () => number;
  queueIdle: () => boolean;
  voicePlaying: () => boolean;
  /** ¿Hay un modo público puesto? Sin ella, nunca. */
  publicMode?: () => boolean;
  turn: ReminderTurn;
  /** Saca por otra vía un aviso que se dijo sin nadie delante. Sin ella, nada. */
  notify?: NoticeRouter['raise'];
  logger: Logger;
  now?: () => number;
}

export interface ReminderRunner {
  tick(): void;
  dispose(): void;
}

export function createReminderRunner(options: ReminderRunnerOptions): ReminderRunner {
  const { store, presence, clientCount, queueIdle, voicePlaying, turn, now = Date.now } = options;
  const logger = options.logger.child({ module: 'ReminderRunner' });
  const publicMode = options.publicMode ?? ((): boolean => false);
  let wasPublic = false;
  let firstTick = true;
  let wasInFront = false;
  let arrivalDue = false;
  let running = false;
  let disposed = false;
  /**
   * Anotaciones que el almacén no aceptó. Se reintentan en cada tic y, hasta
   * que entran, su aviso no se ofrece: si no, uno ya dicho se repetiría (y se
   * pagaría) cada pocos segundos mientras durase el fallo.
   */
  const unrecorded = new Map<string, () => void>();

  function record(id: string, write: () => void): void {
    try {
      write();
      unrecorded.delete(id);
    } catch (err) {
      if (!unrecorded.has(id)) logger.warn('no se pudo actualizar el recordatorio', { id, err });
      unrecorded.set(id, write);
    }
  }

  function notifyAway({ turnId, text, said }: ReminderDelivery): void {
    if (options.notify === undefined || said.length === 0) return;
    try {
      // Un recordatorio y un aviso tienen los mismos niveles: si un día
      // dejan de tenerlos, esto deja de compilar.
      const importance = said.reduce<NoticeImportance>(
        (top, reminder) =>
          noticeImportanceReaches(top, reminder.importance) ? top : reminder.importance,
        'low',
      );
      options.notify({ importance, text, discreet: discreetReminderText(said.length), turnId });
    } catch (err) {
      logger.warn('no se pudo sacar el aviso por otra vía', { turnId, err });
    }
  }

  async function deliver(
    reminders: readonly Reminder[],
    muted: boolean,
    arrivalConsumed: boolean,
    pendingOverflow: boolean,
  ): Promise<void> {
    try {
      let result: ReminderTurnResult | undefined;
      let failure: unknown;
      // Si había alguien delante cuando salió el texto: lo que cuenta en el §6.
      let witnessed = false;
      try {
        result = await turn({
          reminders,
          muted,
          stillWanted: (id) => store.get(id) !== undefined,
          onDelivered: (delivery) => {
            witnessed = presence().inFront;
            if (!witnessed) notifyAway(delivery);
          },
        });
      } catch (err) {
        failure = err;
      }
      // Tras el cierre el almacén puede estar cerrado: no se anota nada. Lo
      // que quede sin anotar se dirá otra vez al arrancar (§6).
      if (disposed) return;
      const { outcome = 'failed', said = [], stoppedBy, turnId } = result ?? {};
      const finishedAt = now();
      const saidIds = new Set(said.map(({ id }) => id));
      // Cortado por el modo público: nadie paró la voz, la cortó el servidor.
      // Se mira el modo de ahora, que es lo que hay: si el dueño lo puso y lo
      // quitó antes de este punto, el corte cuenta como suyo. Lo dicho se da
      // por oído y lo demás espera otra llegada; no se pierde nada.
      const cutByMode = outcome === 'cancelled' && publicMode();
      for (const { id } of said) {
        record(id, () => {
          // Quien para la voz estaba delante. Sin nadie delante, se repite a la llegada.
          if (!cutByMode && (witnessed || stoppedBy === 'cancel')) store.remove(id);
          else store.markPending(id, finishedAt);
        });
      }

      if (
        outcome === 'failed' ||
        (outcome === 'cancelled' && (stoppedBy === 'cancel' || cutByMode))
      ) {
        // Lo que no llegó a decirse espera otra llegada. La de este turno ya
        // se gastó al abrirlo; una que llegue mientras tanto sigue valiendo.
        for (const { id } of reminders) {
          if (!saidIds.has(id))
            record(id, () => {
              store.markPending(id);
            });
        }
        if (outcome === 'failed') {
          logger.warn('falló el turno de recordatorios; los avisos sin decir quedan pendientes', {
            turnId,
            err: failure,
          });
        }
      } else if (outcome === 'cancelled' && stoppedBy === 'owner') {
        // Se reintenta en cuanto la cola se vacíe: la llegada no se ha gastado.
        if (arrivalConsumed) arrivalDue = true;
      } else if (pendingOverflow && presence().inFront) {
        // El tope del lote deja parte de esta llegada para el siguiente tic.
        arrivalDue = true;
      }
    } catch (err) {
      logger.warn('no se pudo registrar el final del turno de recordatorios', { err });
    } finally {
      running = false;
    }
  }

  function tick(): void {
    if (disposed) return;
    try {
      for (const [id, write] of [...unrecorded]) record(id, write);
      const at = now();
      if (firstTick) {
        firstTick = false;
        for (const { id } of store.due(at))
          record(id, () => {
            store.markPending(id);
          });
      }
      const expired = store.purgeExpired(at);
      if (expired > 0) logger.info('se purgaron recordatorios caducados', { count: expired });

      const { inFront, muted, composing } = presence();
      if (inFront && !wasInFront) arrivalDue = true;
      wasInFront = inFront;

      if (clientCount() === 0) {
        for (const { id } of store.due(at))
          record(id, () => {
            store.markPending(id);
          });
        return;
      }
      if (publicMode()) {
        // Espera a que el dueño quite el modo (§6): hasta entonces, a pendientes.
        wasPublic = true;
        for (const { id } of store.due(at))
          record(id, () => {
            store.markPending(id);
          });
        return;
      }
      if (wasPublic) {
        wasPublic = false;
        arrivalDue = true;
      }
      if (running) return;

      const offered = ({ id }: Reminder): boolean => !unrecorded.has(id);
      const arriving = arrivalDue && inFront;
      // Primero lo que vence, por su hora; después los pendientes, por importancia.
      const due = store.due(at).filter(offered);
      const pending = arriving ? store.pending(at).filter(offered) : [];
      const reminders = [...due, ...pending].slice(0, REMINDER_BATCH_MAX);
      if (reminders.length === 0) {
        if (inFront) arrivalDue = false;
        return;
      }
      if (!queueIdle() || voicePlaying() || composing) return;

      if (arriving) arrivalDue = false;
      const pendingInBatch = Math.max(0, reminders.length - due.length);
      running = true;
      void deliver(reminders, muted, arriving, pendingInBatch < pending.length);
    } catch (err) {
      logger.warn('no se pudieron revisar los recordatorios', { err });
    }
  }

  return {
    tick,
    dispose() {
      disposed = true;
    },
  };
}
