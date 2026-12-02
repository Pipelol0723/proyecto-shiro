/**
 * Cola única de turnos (ADR 0036 §1 y §2): atiende un turno a la vez.
 *
 * Orden: primero los turnos del dueño, por orden de llegada; después los
 * avisos del sistema. Los turnos propios de Shiro (encargos y espontáneos)
 * llegan con IN-4 y ocuparán su sitio en ese orden.
 *
 * Cada turno se anuncia con `turn:accepted` al entrar y con `turn:ended` al
 * acabar. Para la cola, un turno acaba cuando acaba su parte del servidor, no
 * cuando deja de sonar su voz: un cliente silenciado nunca la reproduce.
 *
 * La cola no sabe qué hace un turno: le da dos señales y espera a que diga
 * cómo acabó.
 */

import type { EventMap, IEventBus, Logger, TurnOrigin, TurnOutcome } from '@proyecto-shiro/core';

/** Lo que un turno en marcha puede saber de lo que pasa fuera de él. */
export interface TurnSignals {
  /** Se pidió parar este turno. */
  cancelled: AbortSignal;
  /** Llegó otro mensaje del dueño: ya nadie espera esta respuesta. */
  ownerMovedOn: AbortSignal;
}

export interface TurnRequest {
  turnId: string;
  origin: TurnOrigin;
  userId: string;
  /** Id que puso el cliente en su mensaje; vuelve en `turn:accepted`. */
  messageId?: string;
  /** Hace el turno y dice cómo acabó. Si lanza, acaba como `failed`. */
  run: (signals: TurnSignals) => Promise<TurnOutcome>;
}

export interface TurnQueue {
  /** Anuncia el turno y lo pone en la cola. Resuelve cuando acaba, con cómo acabó. */
  enqueue(request: TurnRequest): Promise<TurnOutcome>;
  /**
   * Pide parar un turno, esté esperando o en marcha. Uno que espera conserva
   * su sitio y empieza ya cancelado: su `run` decide qué deja hecho. Devuelve
   * `false` si el turno no existe, ya acabó o ya estaba cancelado.
   */
  cancel(turnId: string): boolean;
  /** Deja de atender: para el turno en marcha y descarta, sin anunciarlo, lo que esperaba. */
  dispose(): void;
}

interface Entry {
  request: TurnRequest;
  /** El `turn:accepted` de este turno: sale antes de que empiece. */
  announced: Promise<void>;
  cancel: AbortController;
  movedOn: AbortController;
  settle: (outcome: TurnOutcome) => void;
}

/** Quién pasa primero. Dentro del mismo nivel, por orden de llegada. */
const RANK: Record<TurnOrigin, number> = { user: 0, system: 1, shiro: 2 };

export function createTurnQueue(options: { bus: IEventBus<EventMap>; logger: Logger }): TurnQueue {
  const { bus } = options;
  const logger = options.logger.child({ module: 'TurnQueue' });
  const waiting: Entry[] = [];
  let running: Entry | undefined;
  let draining = false;
  let disposed = false;

  /** Anunciar un turno no puede parar la cola. */
  const announce = async <K extends 'turn:accepted' | 'turn:ended'>(
    event: K,
    payload: EventMap[K],
  ): Promise<void> => {
    try {
      await bus.emit(event, payload);
    } catch (err) {
      logger.warn(`no se pudo emitir ${event}`, { err });
    }
  };

  const takeNext = (): Entry | undefined => {
    let best: Entry | undefined;
    for (const entry of waiting) {
      if (best === undefined || RANK[entry.request.origin] < RANK[best.request.origin]) {
        best = entry;
      }
    }
    if (best !== undefined) waiting.splice(waiting.indexOf(best), 1);
    return best;
  };

  const runTurn = async (entry: Entry): Promise<TurnOutcome> => {
    await entry.announced;
    // Si ya espera otro mensaje del dueño, este turno nace con él por delante.
    if (waiting.some((other) => other.request.origin === 'user')) entry.movedOn.abort();
    try {
      return await entry.request.run({
        cancelled: entry.cancel.signal,
        ownerMovedOn: entry.movedOn.signal,
      });
    } catch (err) {
      if (entry.cancel.signal.aborted) return 'cancelled';
      logger.error(`el turno ${entry.request.turnId} lanzó un error`, { err });
      return 'failed';
    }
  };

  const drain = async (): Promise<void> => {
    if (draining) return;
    draining = true;
    try {
      for (let entry = takeNext(); entry !== undefined; entry = takeNext()) {
        running = entry;
        const outcome = await runTurn(entry);
        running = undefined;
        const { turnId, origin, userId } = entry.request;
        await announce('turn:ended', { turnId, origin, outcome, userId });
        entry.settle(outcome);
      }
    } finally {
      draining = false;
    }
  };

  return {
    enqueue(request: TurnRequest): Promise<TurnOutcome> {
      if (disposed) return Promise.resolve('cancelled');
      return new Promise<TurnOutcome>((settle) => {
        const { turnId, origin, userId, messageId } = request;
        // Se emite ya, sin esperar: así los anuncios salen en orden de llegada.
        const announced = announce('turn:accepted', {
          turnId,
          origin,
          userId,
          ...(messageId !== undefined ? { messageId } : {}),
        });
        if (origin === 'user') running?.movedOn.abort();
        waiting.push({
          request,
          announced,
          cancel: new AbortController(),
          movedOn: new AbortController(),
          settle,
        });
        void drain();
      });
    },

    cancel(turnId: string): boolean {
      const entry =
        running?.request.turnId === turnId
          ? running
          : waiting.find((other) => other.request.turnId === turnId);
      if (entry === undefined || entry.cancel.signal.aborted) return false;
      entry.cancel.abort();
      return true;
    },

    dispose(): void {
      disposed = true;
      running?.cancel.abort();
      for (const entry of waiting.splice(0)) entry.settle('cancelled');
    },
  };
}
