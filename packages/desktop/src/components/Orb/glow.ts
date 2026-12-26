/**
 * Cuánto brilla el orbe y con qué pulso.
 *
 * El brillo de Shiro es siempre blanco: la emoción se lee en la intensidad y
 * en el pulso. Los valores de cada emoción son los del canon
 * (`docs/design/shiro-design-master/expressions.json`); lo comprueba
 * `tests/components/orb.test.tsx`.
 */

import { isEmotion, type Emotion } from '@proyecto-shiro/core';

/**
 * Los pulsos del canon: fijo, destello al entrar, pulso lento, pico breve que
 * vuelve al reposo y pulso muy lento.
 */
export type GlowPattern = 'steady' | 'flash' | 'pulse' | 'spike' | 'drowsy';

export interface Glow {
  /** Intensidad respecto al reposo (1). */
  level: number;
  pattern: GlowPattern;
  /** Hasta dónde sube un momento al entrar, en un destello o un pico. */
  peak?: number;
}

export type OrbState = 'waking' | 'offline' | 'listening' | 'speaking' | 'thinking' | 'idle';

export const EMOTION_GLOW: Record<Emotion, Glow> = {
  neutral: { level: 1, pattern: 'steady' },
  divertida: { level: 1, pattern: 'flash', peak: 1.2 },
  pensativa: { level: 0.9, pattern: 'pulse' },
  molesta: { level: 0.7, pattern: 'steady' },
  vulnerable: { level: 0.6, pattern: 'steady' },
  sorprendida: { level: 1, pattern: 'spike', peak: 1.3 },
  feliz: { level: 1.1, pattern: 'steady' },
  avergonzada: { level: 0.8, pattern: 'steady' },
  somnolienta: { level: 0.4, pattern: 'drowsy' },
};

/** Lo que hace Shiro manda sobre lo que siente; en reposo y al hablar, la emoción. */
const STATE_GLOW: Partial<Record<OrbState, Glow>> = {
  waking: { level: 0.35, pattern: 'steady' },
  offline: { level: 0.2, pattern: 'steady' },
  listening: { level: 1.2, pattern: 'steady' },
  thinking: { level: 0.9, pattern: 'pulse' },
};

/** Sin oído, el reposo se queda algo por debajo del normal. */
const DEAF_LEVEL = 0.8;

export function orbGlow(state: OrbState, emotion: Emotion, deaf = false): Glow {
  // La emoción llega por la red: una que no se conozca no puede tumbar la app.
  const glow = STATE_GLOW[state] ?? EMOTION_GLOW[isEmotion(emotion) ? emotion : 'neutral'];
  if (!deaf || state !== 'idle') return glow;
  return { ...glow, level: Math.min(glow.level, DEAF_LEVEL) };
}
