/**
 * Decide cuándo toca cada disparo espontáneo del bloque 1 (ADR 0036, §3):
 *
 * - `greeting` sale una vez por arranque del core-host, o tras un rato largo
 *   sin ningún cliente. Una reconexión no es abrir la app.
 * - `return` sale cuando la ventana vuelve a verse tras un rato sin verse o
 *   sin conexión (30 minutos por defecto).
 * - `silence` sale cuando pasa el intervalo del regulador sin que nadie diga nada.
 *
 * Se evalúan por tic: al conectar aún falta el primer informe de presencia
 * para decidir el saludo (§4), y no hay aviso de desconexión.
 * Lo que no puede decirse en el momento se descarta. En el bloque 1 solo
 * los encargos llegan a pendientes (§6).
 */
import type { EventMap, IEventBus, Logger, SpontaneousKind } from '@proyecto-shiro/core';
import type { PresenceState } from '../presence/presence-tracker.js';
import type { Regulation } from './regulator.js';
import { pacedIntervalMs } from './spontaneous-rules.js';
import type { Spontaneous } from './spontaneous.js';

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
    now = Date.now,
  } = options;
  const logger = options.logger.child({ module: 'Triggers' });

  let greetingDue = false;
  let opened = false;
  let lastClientAt: number | undefined;
  let lastInFrontAt: number | undefined;
  let lastActivityAt = now();
  let disposed = false;

  function recordActivity(): void {
    lastActivityAt = now();
  }

  const stopAccepted = bus.on('turn:accepted', recordActivity);
  const stopEnded = bus.on('turn:ended', recordActivity);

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

    let kind: SpontaneousKind;
    if (greetingDue) {
      // Si coinciden el saludo y la vuelta, gana el saludo y la vuelta se consume.
      greetingDue = false;
      kind = 'greeting';
    } else if (awayFor !== undefined && awayFor >= returnAfterMs) {
      kind = 'return';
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
  }

  return { clientConnected, tick, dispose };
}
