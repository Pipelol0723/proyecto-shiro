/**
 * El turno como unidad (ADR 0036 §1): quién lo abre y cómo acaba.
 */

import type { MemoryEntry } from '../interfaces/IMemoryModule.js';
import { NOTE_KINDS } from './notes.js';

/**
 * Quién abre un turno: el dueño con un mensaje (`user`), Shiro con un turno
 * propio (`shiro`), o el sistema con un texto que arma el código sin pasar por
 * el modelo (`system`), como el aviso de self-dev.
 */
export type TurnOrigin = 'user' | 'shiro' | 'system';

/**
 * Cómo acaba un turno: con respuesta (`replied`), en silencio porque Shiro
 * decidió callar (`silent`), sin respuesta por un fallo (`failed`) o parado antes
 * de entregar nada (`cancelled`).
 */
export type TurnOutcome = 'replied' | 'silent' | 'failed' | 'cancelled';

/**
 * Los disparos y el sentido del que sale cada uno (ADR 0036 §3 y su nota de
 * IN-9, y ADR 0037 §5). Listas cerradas: lo que no esté aquí no es un disparo.
 */
export const TURN_TRIGGERS = {
  greeting: 'app',
  return: 'app',
  silence: 'clock',
  reminder: 'clock',
  date: 'memory',
  topic: 'memory',
  opinion: 'clock',
  break: 'app',
  improve: 'app',
} as const;
export type TriggerKind = keyof typeof TURN_TRIGGERS;
export type TriggerSense = (typeof TURN_TRIGGERS)[TriggerKind];

/**
 * Las ocasiones: los momentos en que cabe decir algo espontáneo. Tienen su
 * propio motivo (abrir la app, volver, un silencio largo).
 */
export const OCCASION_KINDS = [
  'greeting',
  'return',
  'silence',
] as const satisfies readonly TriggerKind[];
export type OccasionKind = (typeof OCCASION_KINDS)[number];

/**
 * Las propuestas (IN-9): opinar cuando la conversación se para (`opinion`),
 * proponer un descanso (`break`) y proponer de palabra una mejora propia
 * (`improve`). Tienen momento y motivo propios, como las ocasiones, pero en
 * ellas no sale ningún apunte.
 */
export const PROPOSAL_KINDS = [
  'opinion',
  'break',
  'improve',
] as const satisfies readonly TriggerKind[];
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

/** Lo que abre un turno espontáneo por sí mismo: una ocasión o una propuesta. */
export type MomentKind = OccasionKind | ProposalKind;

/**
 * Los disparos espontáneos: los empieza Shiro y los regulan el §6 y el §8. El
 * resto son encargos (`reminder`): los pidió el dueño y se dicen siempre.
 *
 * A las ocasiones se suman los apuntes (ADR 0037 §5), cuyo disparo se llama
 * como su tipo. No tienen momento propio: un apunte al que le toca sale en una
 * ocasión, en lugar de su motivo. Y las propuestas, que sí lo tienen.
 */
export const SPONTANEOUS_KINDS = [
  ...OCCASION_KINDS,
  ...NOTE_KINDS,
  ...PROPOSAL_KINDS,
] as const satisfies readonly TriggerKind[];
export type SpontaneousKind = (typeof SPONTANEOUS_KINDS)[number];

/** Qué disparó un turno propio. */
export interface TurnTrigger {
  sense: TriggerSense;
  kind: TriggerKind;
}

/** El disparo de un tipo, con su sentido. */
export function turnTrigger(kind: TriggerKind): TurnTrigger {
  return { kind, sense: TURN_TRIGGERS[kind] };
}

/** Valida algo que llega de fuera (el bus, los metadatos de la memoria). */
export function isTurnTrigger(value: unknown): value is TurnTrigger {
  if (typeof value !== 'object' || value === null || !('kind' in value) || !('sense' in value)) {
    return false;
  }
  const { kind, sense } = value;
  return (
    typeof kind === 'string' &&
    Object.hasOwn(TURN_TRIGGERS, kind) &&
    sense === TURN_TRIGGERS[kind as TriggerKind]
  );
}

/**
 * ¿Es la respuesta de un turno propio? Lo dice la marca de origen de sus
 * metadatos (ADR 0036 §7). La memoria local los guarda enteros; Letta, solo
 * esa marca, como etiqueta.
 */
export function isOwnTurnEntry(entry: Pick<MemoryEntry, 'role' | 'metadata'>): boolean {
  return entry.role === 'assistant' && entry.metadata?.origin === 'shiro';
}

/**
 * ¿Es la respuesta de un turno que decía un recordatorio? Es un turno propio,
 * pero no algo que Shiro dijera por su cuenta: se lo pidieron. Solo lo sabe
 * la memoria local, que guarda el disparo; lo que vuelve de Letta se ve como
 * cualquier otro turno propio.
 */
export function isReminderEntry(entry: Pick<MemoryEntry, 'role' | 'metadata'>): boolean {
  const trigger = entry.metadata?.trigger;
  return isOwnTurnEntry(entry) && isTurnTrigger(trigger) && trigger.kind === 'reminder';
}
