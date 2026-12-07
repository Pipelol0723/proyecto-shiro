/**
 * De un disparo espontáneo a un turno (ADR 0036 §5 y §6). Primero consulta las
 * reglas sin modelo, después pide un juicio barato si el disparo lo requiere
 * y, si sigue teniendo sentido, pide un turno propio.
 *
 * Cuenta como intento en cuanto se pide el juicio o se abre el turno. Un
 * disparo descartado antes de ambos pasos no cambia el intervalo.
 *
 * La cuenta de turnos sin respuesta se pone a cero con `turn:accepted` del
 * dueño: al entrar en la cola se reconocen igual los mensajes escritos y los
 * dictados, que no siempre pasan por `user:message`.
 *
 * Solo hay un intento a la vez. Lo que no puede decirse en el momento se
 * descarta: en el bloque 1 los disparos espontáneos no llegan a pendientes.
 */

import type {
  EventMap,
  IEventBus,
  Logger,
  SpontaneousKind,
  TurnOutcome,
} from '@proyecto-shiro/core';
import type { InitiativePacing, InitiativeStore } from '@proyecto-shiro/core/node';
import type { PresenceState } from '../presence/presence-tracker.js';
import type { CapStatus } from '../usage/usage-meter.js';
import type { Judge } from './judge.js';
import type { OwnTurn, OwnTurnSkip } from './own-turn.js';
import type { Regulation } from './regulator.js';
import { spontaneousBlock, type SpontaneousBlock } from './spontaneous-rules.js';

const JUDGED_KINDS: ReadonlySet<SpontaneousKind> = new Set(['silence']);

/**
 * Por qué un disparo espontáneo no llegó a abrir turno. A los motivos del
 * turno propio y de las reglas se suman tres: `running` (ya hay un intento en
 * marcha), `judge` (el juicio dijo que no) y `stale` (el dueño dijo algo
 * mientras se esperaba el juicio).
 */
export type SpontaneousSkip = OwnTurnSkip | SpontaneousBlock | 'judge' | 'stale' | 'running';

export type SpontaneousResult =
  | { opened: false; reason: SpontaneousSkip }
  | { opened: true; turnId: string; outcome: TurnOutcome };

/** Lo que este módulo necesita del almacén de la iniciativa. */
export type PacingStore = Pick<InitiativeStore, 'getPacing' | 'recordAttemptEnd' | 'setUnanswered'>;

export interface SpontaneousOptions {
  bus: IEventBus<EventMap>;
  regulation: () => Regulation;
  capStatus: () => CapStatus;
  /** La cola del servidor está vacía. */
  queueIdle: () => boolean;
  presence: () => PresenceState;
  voicePlaying: () => boolean;
  judge: Judge;
  ownTurn: OwnTurn;
  /** Dónde se guardan las cuentas entre arranques. Sin él, solo viven en memoria. */
  store?: PacingStore;
  logger: Logger;
  /** Para los tests. Sin ella, `Date.now`. */
  now?: () => number;
}

export interface Spontaneous {
  /**
   * Lo que impide ahora mismo un intento de ese tipo, sin efectos ni log:
   * regulador, tope, cola y reglas 4, 5, 7 y 8. `undefined` si nada lo impide.
   */
  check(kind: SpontaneousKind): SpontaneousSkip | undefined;
  /** Intenta decir algo por un disparo. Resuelve cuando acaba; no rechaza. */
  attempt(kind: SpontaneousKind): Promise<SpontaneousResult>;
  /** Las cuentas de las reglas 7 y 8 (una copia). */
  pacing(): InitiativePacing;
  dispose(): void;
}

export function createSpontaneous(options: SpontaneousOptions): Spontaneous {
  const {
    bus,
    regulation,
    capStatus,
    queueIdle,
    presence,
    voicePlaying,
    judge,
    ownTurn,
    store,
    now = Date.now,
  } = options;
  const logger = options.logger.child({ module: 'Spontaneous' });
  let pacing: InitiativePacing = { unanswered: 0 };
  try {
    if (store !== undefined) pacing = { ...store.getPacing() };
  } catch (err) {
    logger.warn('no se pudieron leer las cuentas de iniciativa', { err });
  }

  let running = false;
  let ownerSpoke = false;

  function recordAttemptEnd(): void {
    const at = now();
    pacing.lastAttemptEndedAt = at;
    try {
      store?.recordAttemptEnd(at);
    } catch (err) {
      logger.warn('no se pudo guardar el final del intento espontáneo', { err });
    }
  }

  function setUnanswered(count: number): void {
    pacing.unanswered = count;
    try {
      store?.setUnanswered(count);
    } catch (err) {
      logger.warn('no se pudo guardar la cuenta de turnos sin respuesta', { err });
    }
  }

  const dispose = bus.on('turn:accepted', (event) => {
    // Por el bus llega también lo que mande un cliente: sin forma, no cuenta.
    if (event?.origin !== 'user') return;
    if (running) ownerSpoke = true;
    if (pacing.unanswered !== 0) setUnanswered(0);
  });

  function checkRules(kind: SpontaneousKind): SpontaneousSkip | undefined {
    const { kinds, minIntervalMs = 0 } = regulation();
    if (!kinds.has(kind)) return 'regulator';
    const cap = capStatus();
    if (cap === 'reached') return 'cap';
    if (cap === 'unknown') return 'cap-unknown';
    if (!queueIdle()) return 'busy';
    return spontaneousBlock({
      presence: presence(),
      voicePlaying: voicePlaying(),
      pacing,
      minIntervalMs,
      now: now(),
    });
  }

  function check(kind: SpontaneousKind): SpontaneousSkip | undefined {
    return running ? 'running' : checkRules(kind);
  }

  function skip(kind: SpontaneousKind, reason: SpontaneousSkip): SpontaneousResult {
    logger.debug('el disparo espontáneo no abre turno', { kind, reason });
    return { opened: false, reason };
  }

  async function openTurn(kind: SpontaneousKind): Promise<SpontaneousResult> {
    let counted = false;
    try {
      if (JUDGED_KINDS.has(kind)) {
        counted = true;
        if (!(await judge.ask(kind))) return { opened: false, reason: 'judge' };
        // El juicio tarda. Si entretanto el dueño dijo algo, el motivo del
        // disparo ya no vale; y pudo ponerse a escribir o irse.
        if (ownerSpoke) return { opened: false, reason: 'stale' };
        const reason = checkRules(kind);
        if (reason !== undefined) return { opened: false, reason };
      }

      const result = await ownTurn(kind);
      if (result.opened) counted = true;
      return result;
    } finally {
      if (counted) recordAttemptEnd();
    }
  }

  async function attempt(kind: SpontaneousKind): Promise<SpontaneousResult> {
    try {
      const reason = check(kind);
      if (reason !== undefined) return skip(kind, reason);

      running = true;
      ownerSpoke = false;
      try {
        const result = await openTurn(kind);
        if (!result.opened) return skip(kind, result.reason);

        const { turnId, outcome } = result;
        if (outcome === 'replied' && !ownerSpoke) setUnanswered(pacing.unanswered + 1);
        logger.debug('el disparo espontáneo abrió turno', {
          kind,
          turnId,
          outcome,
          unanswered: pacing.unanswered,
        });
        return result;
      } finally {
        running = false;
      }
    } catch (err) {
      logger.warn('falló el intento espontáneo', { err, kind });
      return skip(kind, 'busy');
    }
  }

  return { check, attempt, pacing: () => ({ ...pacing }), dispose };
}
