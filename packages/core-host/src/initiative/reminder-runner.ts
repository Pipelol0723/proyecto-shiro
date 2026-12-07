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
 * - Si se dijo sin nadie delante, queda pendiente con la hora en que se dijo y
 *   se repite una vez a la llegada.
 * - Si el dueño cancela el turno antes del texto, vuelve a pendientes hasta la
 *   próxima llegada. Si lo que llega es otro mensaje suyo, se reintenta en
 *   cuanto la cola se vacía.
 * - Un turno que falla deja sus avisos en pendientes: un fallo que se repite
 *   no abre un turno cada pocos segundos.
 * - Los caducados se borran sin decirse.
 *
 * Un tic nunca lanza: un fallo del almacén se anota y se vuelve a mirar en el
 * siguiente.
 */

import type { Logger } from '@proyecto-shiro/core';
import { REMINDER_IMPORTANCES, type Reminder, type ReminderStore } from '@proyecto-shiro/core/node';
import type { PresenceState } from '../presence/presence-tracker.js';
import type { ReminderTurn, ReminderTurnResult } from './reminder-turn.js';

/** Cuántos avisos caben en un turno. */
export const REMINDER_BATCH_MAX = 10;

export interface ReminderRunnerOptions {
  store: Pick<ReminderStore, 'due' | 'pending' | 'markPending' | 'remove' | 'get' | 'purgeExpired'>;
  presence: () => PresenceState;
  clientCount: () => number;
  queueIdle: () => boolean;
  voicePlaying: () => boolean;
  turn: ReminderTurn;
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
  let firstTick = true;
  let wasInFront = false;
  let arrivalDue = false;
  let running = false;
  let disposed = false;

  function record(id: string, write: () => void): void {
    try {
      write();
    } catch (err) {
      logger.warn('no se pudo actualizar el recordatorio', { id, err });
    }
  }

  async function deliver(
    reminders: readonly Reminder[],
    muted: boolean,
    includedPending: boolean,
    pendingOverflow: boolean,
  ): Promise<void> {
    try {
      let result: ReminderTurnResult | undefined;
      let failure: unknown;
      try {
        result = await turn({ reminders, muted, stillWanted: (id) => store.get(id) !== undefined });
      } catch (err) {
        failure = err;
      }
      // Tras el cierre el almacén puede estar cerrado: no se anota nada. Lo
      // que quede sin anotar se dirá otra vez al arrancar (§6).
      if (disposed) return;
      const { outcome = 'failed', said = [], stoppedBy, turnId } = result ?? {};
      const { inFront } = presence();
      const finishedAt = now();
      const saidIds = new Set(said.map(({ id }) => id));
      for (const { id, saidAt } of said) {
        record(id, () => {
          if (saidAt !== undefined || inFront || stoppedBy === 'cancel') store.remove(id);
          else store.markPending(id, finishedAt);
        });
      }

      if (outcome === 'failed' || (outcome === 'cancelled' && stoppedBy === 'cancel')) {
        // Un aviso recién aplazado espera otra llegada, aunque esta solo tuviera vencimientos.
        arrivalDue = false;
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
        if (includedPending) arrivalDue = true;
      } else if ((outcome === 'replied' || stoppedBy === 'empty') && pendingOverflow && inFront) {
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
      if (running) return;

      const due = store.due(at);
      const pending = arrivalDue && inFront ? store.pending(at) : [];
      const pendingIds = new Set(pending.map(({ id }) => id));
      const eligible = new Map([...due, ...pending].map((reminder) => [reminder.id, reminder]));
      const reminders = [...eligible.values()]
        .sort(
          (a, b) =>
            REMINDER_IMPORTANCES.indexOf(b.importance) -
              REMINDER_IMPORTANCES.indexOf(a.importance) || a.dueAt - b.dueAt,
        )
        .slice(0, REMINDER_BATCH_MAX);
      if (reminders.length === 0) {
        if (inFront) arrivalDue = false;
        return;
      }
      if (!queueIdle() || voicePlaying() || composing) return;

      const pendingInBatch = reminders.filter(({ id }) => pendingIds.has(id)).length;
      if (pendingInBatch > 0) arrivalDue = false;
      running = true;
      void deliver(reminders, muted, pendingInBatch > 0, pendingInBatch < pendingIds.size);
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
