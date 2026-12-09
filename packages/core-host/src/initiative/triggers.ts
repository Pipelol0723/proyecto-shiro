/**
 * Decide cuándo toca cada disparo espontáneo del bloque 1 (ADR 0036, §3) y
 * de IN-9 (su nota en el mismo ADR):
 *
 * - `greeting` sale una vez por arranque del core-host, o tras un rato largo
 *   sin ningún cliente. Una reconexión no es abrir la app.
 * - `return` sale cuando la ventana vuelve a verse tras un rato sin verse o
 *   sin conexión (30 minutos por defecto).
 * - `silence` sale cuando pasa el intervalo del regulador sin que nadie diga nada.
 * - `opinion` sale cuando la conversación lleva un rato parada (10 minutos)
 *   desde que Shiro contestó al dueño. Hay una oportunidad por pausa, y se
 *   pierde si el dueño tarda el doble en estar delante.
 * - `break` sale cuando el dueño lleva mucho rato seguido delante (120
 *   minutos). Una ausencia de 5 minutos o más reinicia la cuenta, y
 *   proponerlo, también. La cuenta corre aunque la iniciativa esté apagada.
 * - `improve` sale cuando en la última hora han fallado varios turnos (3).
 *   Un turno que falla en la nube y después en local cuenta una vez.
 *
 * Se evalúan por tic: al conectar aún falta el primer informe de presencia
 * para decidir el saludo (§4), y no hay aviso de desconexión. Si coinciden
 * varios sale uno, por este orden: `greeting`, `return`, `improve`, `break`,
 * `opinion` y `silence`.
 *
 * `greeting`, `return`, `silence` y `opinion` se descartan si no pueden decirse
 * en el momento. `break` e `improve` no se guardan, pero su motivo sigue en
 * pie: se vuelven a mirar en cada tic hasta que las reglas dejen paso.
 *
 * Los eventos del bus se leen con cuidado: por él llega también lo que mande
 * un cliente, y uno sin forma no cuenta.
 */
import type { EventMap, IEventBus, Logger, MomentKind } from '@proyecto-shiro/core';
import type { PresenceState } from '../presence/presence-tracker.js';
import type { Regulation } from './regulator.js';
import { pacedIntervalMs } from './spontaneous-rules.js';
import type { Spontaneous } from './spontaneous.js';

/** Cuánto tiempo cuenta un fallo para `improve`. */
export const IMPROVE_WINDOW_MS = 60 * 60_000;

export interface TriggersOptions {
  bus: IEventBus<EventMap>;
  presence: () => PresenceState;
  clientCount: () => number;
  regulation: () => Regulation;
  spontaneous: Pick<Spontaneous, 'check' | 'attempt' | 'pacing'>;
  /** `initiative.return_after_minutes`, en ms. */
  returnAfterMs: number;
  /** `initiative.greeting_after_minutes`, en ms. */
  greetingAfterMs: number;
  /** `initiative.opinion_after_minutes`, en ms. */
  opinionAfterMs: number;
  /** `initiative.break_after_minutes`, en ms. */
  breakAfterMs: number;
  /** `initiative.break_rest_minutes`, en ms. */
  breakRestMs: number;
  /** `initiative.improve_after_failures`. */
  improveAfterFailures: number;
  logger: Logger;
  /** Para los tests. Sin ella, `Date.now`. */
  now?: () => number;
}

export interface Triggers {
  /** Un cliente acaba de conectar. */
  clientConnected(): void;
  /** Mira si toca algún disparo. Lo llama un temporizador cada pocos segundos. */
  tick(): void;
  dispose(): void;
}

export function createTriggers(options: TriggersOptions): Triggers {
  const {
    bus,
    presence,
    clientCount,
    regulation,
    spontaneous,
    returnAfterMs,
    greetingAfterMs,
    opinionAfterMs,
    breakAfterMs,
    breakRestMs,
    improveAfterFailures,
    now = Date.now,
  } = options;
  const logger = options.logger.child({ module: 'Triggers' });

  let greetingDue = false;
  let opened = false;
  let lastClientAt: number | undefined;
  let lastInFrontAt: number | undefined;
  let frontSince: number | undefined;
  let opinionSince: number | undefined;
  const failedAt: number[] = [];
  let lastFailedTurnId: string | undefined;
  let lastActivityAt = now();
  let disposed = false;

  const stopAccepted = bus.on('turn:accepted', () => {
    lastActivityAt = now();
    opinionSince = undefined;
  });
  const stopEnded = bus.on('turn:ended', (event) => {
    lastActivityAt = now();
    if (event?.origin === 'user' && event?.outcome === 'replied') opinionSince = lastActivityAt;
  });
  const stopFailed = bus.on('llm:failed', (event) => {
    if (typeof event?.turnId !== 'string' || event.turnId === lastFailedTurnId) return;
    lastFailedTurnId = event.turnId;
    failedAt.push(now());
    if (failedAt.length > improveAfterFailures) failedAt.shift();
  });

  function clientConnected(): void {
    if (disposed) return;
    const t = now();
    if (!opened || (lastClientAt !== undefined && t - lastClientAt >= greetingAfterMs)) {
      greetingDue = true;
      opened = true;
    }
    lastClientAt = t;
  }

  function silenceDue(t: number): boolean {
    const { kinds, minIntervalMs = 0 } = regulation();
    return (
      kinds.has('silence') &&
      t - lastActivityAt >= pacedIntervalMs(minIntervalMs, spontaneous.pacing().unanswered) &&
      spontaneous.check('silence') === undefined
    );
  }

  function opinionDue(t: number): boolean {
    if (opinionSince === undefined) return false;
    const paused = t - opinionSince;
    if (paused < opinionAfterMs) return false;
    opinionSince = undefined;
    return (
      paused < 2 * opinionAfterMs &&
      regulation().kinds.has('opinion') &&
      spontaneous.check('opinion') === undefined
    );
  }

  function breakDue(t: number): boolean {
    return (
      regulation().kinds.has('break') &&
      frontSince !== undefined &&
      t - frontSince >= breakAfterMs &&
      spontaneous.check('break') === undefined
    );
  }

  function improveDue(t: number): boolean {
    for (let at = failedAt[0]; at !== undefined && t - at >= IMPROVE_WINDOW_MS; at = failedAt[0]) {
      failedAt.shift();
    }
    return (
      regulation().kinds.has('improve') &&
      failedAt.length >= improveAfterFailures &&
      spontaneous.check('improve') === undefined
    );
  }

  function tick(): void {
    if (disposed) return;
    const t = now();
    if (clientCount() > 0) lastClientAt = t;
    if (!presence().inFront) return;

    // Si el reloj retrocede, las diferencias negativas no alcanzan los umbrales.
    // Tras una suspensión, una diferencia larga con la ventana a la vista cuenta como vuelta.
    const awayFor = lastInFrontAt === undefined ? undefined : t - lastInFrontAt;
    // La marca se actualiza incluso con la iniciativa apagada: attempt descarta
    // el disparo y, al encenderla, las marcas ya están al día.
    lastInFrontAt = t;
    if (
      frontSince === undefined ||
      awayFor === undefined ||
      awayFor < 0 ||
      awayFor >= breakRestMs
    ) {
      frontSince = t;
    }

    let kind: MomentKind;
    if (greetingDue) {
      // Si coinciden el saludo y la vuelta, gana el saludo y la vuelta se consume.
      greetingDue = false;
      kind = 'greeting';
    } else if (awayFor !== undefined && awayFor >= returnAfterMs) {
      kind = 'return';
    } else if (improveDue(t)) {
      failedAt.length = 0;
      kind = 'improve';
    } else if (breakDue(t)) {
      frontSince = t;
      kind = 'break';
    } else if (opinionDue(t)) {
      kind = 'opinion';
    } else if (silenceDue(t)) {
      kind = 'silence';
    } else {
      return;
    }

    logger.debug('toca un disparo espontáneo', { kind });
    void spontaneous.attempt(kind).catch((err: unknown) => {
      logger.warn('falló el disparo espontáneo', { kind, err });
    });
  }

  function dispose(): void {
    disposed = true;
    stopAccepted();
    stopEnded();
    stopFailed();
  }

  return { clientConnected, tick, dispose };
}
