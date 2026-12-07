/**
 * Reglas 4, 5, 7 y 8 de cuándo habla y cuándo calla Shiro (ADR 0036 §6).
 * Las reglas 1 a 3 las comprueba own-turn.ts y la 6 llega con AV-4.
 *
 * Contar los turnos espontáneos entregados desde el último mensaje del dueño
 * y duplicar el intervalo por cada uno da los mismos tiempos que el ADR:
 * si el dueño habla antes de que toque el siguiente, la cuenta vuelve a cero.
 */
import type { InitiativePacing } from '@proyecto-shiro/core/node';
import type { PresenceState } from '../presence/presence-tracker.js';

/** La regla del §6 que no deja hablar ahora. */
export type SpontaneousBlock = 'away' | 'composing' | 'voice' | 'muted' | 'insisting' | 'interval';

/** Turnos espontáneos seguidos sin respuesta a partir de los cuales Shiro no empieza nada más (regla 8). */
export const MAX_UNANSWERED = 3;

/** El intervalo mínimo vigente: cada turno espontáneo sin respuesta duplica el del regulador (regla 8). */
export function pacedIntervalMs(minIntervalMs: number, unanswered: number): number {
  const count = Number.isInteger(unanswered)
    ? Math.max(0, Math.min(unanswered, MAX_UNANSWERED))
    : 0;
  return minIntervalMs * 2 ** count;
}

export interface SpontaneousSituation {
  presence: PresenceState;
  voicePlaying: boolean;
  pacing: InitiativePacing;
  /** El intervalo mínimo del regulador, sin duplicar. */
  minIntervalMs: number;
  /** Ahora, en ms desde la época. */
  now: number;
}

/** La primera regla del §6 (4, 5, 7 u 8) que no se cumple; `undefined` si se cumplen todas. */
export function spontaneousBlock({
  presence,
  voicePlaying,
  pacing,
  minIntervalMs,
  now,
}: SpontaneousSituation): SpontaneousBlock | undefined {
  if (!presence.inFront) return 'away';
  if (presence.composing) return 'composing';
  if (voicePlaying) return 'voice';
  if (presence.muted) return 'muted';
  if (pacing.unanswered >= MAX_UNANSWERED) return 'insisting';

  const { lastAttemptEndedAt } = pacing;
  // Si el reloj retrocedió, ignorar la marca futura evita que Shiro se quede muda.
  if (
    lastAttemptEndedAt !== undefined &&
    lastAttemptEndedAt <= now &&
    now - lastAttemptEndedAt < pacedIntervalMs(minIntervalMs, pacing.unanswered)
  ) {
    return 'interval';
  }
  return undefined;
}
