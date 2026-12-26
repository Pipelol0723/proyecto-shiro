/**
 * Cola única de turnos (ADR 0036 §1 y §2): atiende un turno a la vez.
 *
 * Orden: primero los turnos del dueño, por orden de llegada; después los
 * avisos del sistema y, al final, los turnos espontáneos. Quien abre un turno
 * espontáneo solo lo encola con la cola vacía (`idle`) y lo descarta si se
 * dispara `displaced`. Un encargo (un recordatorio) entra igual, con la cola
 * vacía y como turno de origen `shiro`, pero no mira `displaced`: solo lo
 * paran el dueño o una cancelación, y quien lo abrió lo vuelve a intentar
 * (`initiative/reminder-runner.ts`).
 *
 * Cada turno se anuncia con `turn:accepted` al entrar y con `turn:ended` al
 * acabar. Para la cola, un turno acaba cuando acaba su parte del servidor, no
 * cuando deja de sonar su voz: un cliente silenciado nunca la reproduce.
 *
 * La cola no sabe qué hace un turno: le da tres señales y espera a que diga
 * cómo acabó.
 *
 * `turn:cancel`, con el que un cliente pide parar un turno, lo escucha la
 * cola: equivale a `cancel(turnId)`.
 *
 * Los dos anuncios se esperan: un turno no empieza hasta que su
 * `turn:accepted` ha salido, ni el siguiente hasta que ha salido el
 * `turn:ended` del anterior. Por eso ni un `run` ni un manejador de esos dos
 * eventos pueden esperar a un `enqueue` suyo: se quedarían esperándose a sí
 * mismos. Encolar sin esperar sí se puede.
 *
 * Cada turno tiene un ámbito, `private` o `public` (ADR 0037 §6), que la
 * cola fija al aceptarlo y no cambia: sale en su `turn:accepted` y se lo da
 * a su `run`. `cancelScope` para todos los de un ámbito; con él se cortan
 * los turnos privados al poner un modo público.
 */

import type {
  EventMap,
  IEventBus,
  Logger,
  MemoryScope,
  TurnOrigin,
  TurnOutcome,
  TurnTrigger,
} from '@proyecto-shiro/core';

/** Lo que un turno en marcha puede saber de lo que pasa fuera de él. */
export interface TurnSignals {
  /** Se pidió parar este turno. */
  cancelled: AbortSignal;
  /** Llegó otro mensaje del dueño: ya nadie espera esta respuesta. */
  ownerMovedOn: AbortSignal;
  /**
   * Entró otro turno en la cola después de este, sea de quien sea. Lo mira lo
   * espontáneo, que se descarta (ADR 0036 §1); los demás turnos no.
   */
  displaced: AbortSignal;
}

/** Lo que la cola fija de un turno al aceptarlo. */
export interface TurnContext {
  /** El ámbito del turno: no cambia aunque cambie el modo de actividad. */
  scope: MemoryScope;
}

export interface TurnRequest {
  turnId: string;
  origin: TurnOrigin;
  userId: string;
  /** Id que puso el cliente en su mensaje; vuelve en `turn:accepted`. */
  messageId?: string;
  /** Solo en los turnos propios: qué lo disparó. Sale en `turn:accepted`. */
  trigger?: TurnTrigger;
  /** Hace el turno y dice cómo acabó. Si lanza, acaba como `failed`. */
  run: (signals: TurnSignals, context: TurnContext) => Promise<TurnOutcome>;
}

export interface TurnQueue {
  /** Anuncia el turno y lo pone en la cola. Resuelve cuando acaba, con cómo acabó. */
  enqueue(request: TurnRequest): Promise<TurnOutcome>;
  /**
   * ¿Está vacía? Sin turno en marcha ni esperando, y con el `turn:ended` del
   * último ya emitido. Lo espontáneo solo se encola así (ADR 0036 §1). Tras
   * `dispose()` es `false`.
   */
  idle(): boolean;
  /** Los turnos del dueño que siguen sin acabar: el que atiende y los que esperan. */
  pendingOwnerTurns(): string[];
  /**
   * Pide parar un turno, esté esperando o en marcha. Uno que espera conserva
   * su sitio y empieza ya cancelado: su `run` decide qué deja hecho. Devuelve
   * `false` si el turno no existe, ya acabó o ya estaba cancelado.
   */
  cancel(turnId: string): boolean;
  /**
   * Pide parar todos los turnos de un ámbito, en marcha o esperando, como
   * `cancel`, y resuelve cuando todos han acabado y su `turn:ended` ha salido.
   * No toca los de otro ámbito. No puede esperarlo un `run` ni un manejador
   * de `turn:accepted` o de `turn:ended`: se esperaría a sí mismo.
   */
  cancelScope(scope: MemoryScope): Promise<void>;
  /**
   * Deja de atender, para el cierre del servidor: pide parar al turno en
   * marcha, sin esperarlo, y descarta lo que esperaba. Es el único caso en que
   * un turno aceptado se queda sin su `turn:ended`.
   */
  dispose(): void;
}

interface Entry {
  request: TurnRequest;
  scope: MemoryScope;
  /** Se resuelve cuando ha salido el `turn:accepted` de este turno. */
  announced: Promise<void>;
  cancel: AbortController;
  movedOn: AbortController;
  displaced: AbortController;
  settle: (outcome: TurnOutcome) => void;
  /** Se resuelve cuando el turno ha acabado del todo, o al cerrar la cola. */
  ended: Promise<void>;
  markEnded: () => void;
}

/** Quién pasa primero. Dentro del mismo nivel, por orden de llegada. */
const RANK: Record<TurnOrigin, number> = { user: 0, system: 1, shiro: 2 };

export interface TurnQueueOptions {
  bus: IEventBus<EventMap>;
  logger: Logger;
  /** El ámbito de un turno que se acepta ahora. Sin ella, todos son privados. */
  scope?: () => MemoryScope;
}

export function createTurnQueue(options: TurnQueueOptions): TurnQueue {
  const { bus } = options;
  const logger = options.logger.child({ module: 'TurnQueue' });
  const waiting: Entry[] = [];
  let running: Entry | undefined;
  /** El turno que ya acabó y cuyo `turn:ended` aún está saliendo. */
  let closing: Entry | undefined;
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
    // Uno cancelado no cuenta: nadie lo va a atender.
    const ownerWaiting = waiting.some(
      (other) => other.request.origin === 'user' && !other.cancel.signal.aborted,
    );
    if (ownerWaiting) entry.movedOn.abort();
    try {
      return await entry.request.run(
        {
          cancelled: entry.cancel.signal,
          ownerMovedOn: entry.movedOn.signal,
          displaced: entry.displaced.signal,
        },
        { scope: entry.scope },
      );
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
        closing = entry;
        const { turnId, origin, userId } = entry.request;
        await announce('turn:ended', { turnId, origin, outcome, userId });
        closing = undefined;
        entry.settle(outcome);
        entry.markEnded();
      }
    } finally {
      draining = false;
    }
  };

  const cancel = (turnId: string): boolean => {
    const entry =
      running?.request.turnId === turnId
        ? running
        : waiting.find((other) => other.request.turnId === turnId);
    if (entry === undefined || entry.cancel.signal.aborted) return false;
    entry.cancel.abort();
    return true;
  };

  // `turn:cancel` lo manda un cliente (ADR 0036 §2): el tipo de lo que trae
  // no está garantizado.
  const stopListening = bus.on('turn:cancel', (payload) => {
    const turnId: unknown = payload.turnId;
    if (typeof turnId !== 'string') return;
    if (cancel(turnId)) logger.info(`turno ${turnId} cancelado a petición de un cliente`);
  });

  return {
    enqueue(request: TurnRequest): Promise<TurnOutcome> {
      if (disposed) return Promise.resolve('cancelled');
      return new Promise<TurnOutcome>((settle) => {
        const { turnId, origin, userId, messageId, trigger } = request;
        if (origin === 'user') running?.movedOn.abort();
        // Cualquier llegada desplaza a los que ya estaban.
        running?.displaced.abort();
        for (const entry of waiting) entry.displaced.abort();
        // El turno entra en la cola antes de anunciarse: quien escucha su
        // `turn:accepted` ya puede cancelarlo, y si encola otro, va detrás.
        let markAnnounced: () => void = () => undefined;
        const announced = new Promise<void>((resolve) => {
          markAnnounced = resolve;
        });
        let markEnded: () => void = () => undefined;
        const ended = new Promise<void>((resolve) => {
          markEnded = resolve;
        });
        // El ámbito se lee una vez, aquí: es el del momento en que se acepta.
        const scope = options.scope?.() ?? 'private';
        waiting.push({
          request,
          scope,
          announced,
          cancel: new AbortController(),
          movedOn: new AbortController(),
          displaced: new AbortController(),
          settle,
          ended,
          markEnded,
        });
        // Se emite ya, sin esperar: así los anuncios salen en orden de llegada.
        void announce('turn:accepted', {
          turnId,
          origin,
          scope,
          userId,
          ...(messageId !== undefined ? { messageId } : {}),
          ...(trigger !== undefined ? { trigger } : {}),
        }).then(markAnnounced);
        void drain();
      });
    },

    idle(): boolean {
      return !disposed && !draining && waiting.length === 0;
    },

    pendingOwnerTurns(): string[] {
      return [...(running !== undefined ? [running] : []), ...waiting]
        .filter(({ request }) => request.origin === 'user')
        .map(({ request }) => request.turnId);
    },

    cancel,

    async cancelScope(scope: MemoryScope): Promise<void> {
      const live = [...(running !== undefined ? [running] : []), ...waiting].filter(
        (entry) => entry.scope === scope,
      );
      let stopped = 0;
      for (const entry of live) {
        if (entry.cancel.signal.aborted) continue;
        entry.cancel.abort();
        stopped += 1;
      }
      if (stopped > 0) logger.info(`${String(stopped)} turnos de ámbito ${scope} cancelados`);
      // El que ya acabó no se cancela, pero su final también se espera.
      const finishing = closing?.scope === scope ? [closing] : [];
      await Promise.all([...finishing, ...live].map((entry) => entry.ended));
    },

    dispose(): void {
      disposed = true;
      stopListening();
      running?.cancel.abort();
      // Quien espere a `cancelScope` deja de esperar, también por el turno en
      // marcha: puede no atender a la cancelación.
      running?.markEnded();
      closing?.markEnded();
      for (const entry of waiting.splice(0)) {
        entry.settle('cancelled');
        entry.markEnded();
      }
    },
  };
}
