/**
 * Reglas 4 a 8 de cuándo habla y cuándo calla Shiro (ADR 0036 §6). Las
 * reglas 1 a 3 las comprueba own-turn.ts. De la 6 se mira el modo de
 * actividad del dueño (ADR 0037 §6); dormir a Shiro llega con AV-4. Desde
 * SE-1 hay una razón más para callar, que sale del sentido del equipo: que el
 * dueño esté en una llamada (ADR 0038 §5). La otra, que lleve un rato sin
 * tocar el equipo, entra por la presencia: deja de estar «delante».
 *
 * Contar los turnos espontáneos entregados desde el último mensaje del dueño
 * y duplicar el intervalo por cada uno da los mismos tiempos que el ADR:
 * si el dueño habla antes de que toque el siguiente, la cuenta vuelve a cero.
 */
import type { ActivityMode } from '@proyecto-shiro/core';
import type { InitiativePacing } from '@proyecto-shiro/core/node';
import type { PresenceState } from '../presence/presence-tracker.js';

/** La regla del §6 que no deja hablar ahora. */
export type SpontaneousBlock =
  'away' | 'composing' | 'voice' | 'muted' | 'call' | 'activity' | 'insisting' | 'interval';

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
  /** El dueño tiene delante un programa que marcó como llamada (ADR 0038 §5). Sin él, no. */
  inCall?: boolean;
  /** El modo de actividad del dueño (ADR 0035). Sin él, ninguno. */
  activity?: ActivityMode;
  pacing: InitiativePacing;
  /** El intervalo mínimo del regulador, sin duplicar. */
  minIntervalMs: number;
  /** Ahora, en ms desde la época. */
  now: number;
}

/** La primera regla del §6 (de la 4 a la 8) que no se cumple; `undefined` si se cumplen todas. */
export function spontaneousBlock({
  presence,
  voicePlaying,
  inCall,
  activity,
  pacing,
  minIntervalMs,
  now,
}: SpontaneousSituation): SpontaneousBlock | undefined {
  if (!presence.inFront) return 'away';
  if (presence.composing) return 'composing';
  if (voicePlaying) return 'voice';
  if (presence.muted) return 'muted';
  // En una llamada, Shiro no empieza nada por su cuenta (ADR 0038 §5).
  if (inCall === true) return 'call';
  // Jugando o en directo, Shiro no empieza nada por su cuenta (regla 6).
  if (activity !== undefined && activity !== 'none') return 'activity';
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
