/**
 * El regulador de la iniciativa (ADR 0036 §8): qué tipos de disparo espontáneo
 * deja pasar cada nivel y cuánto hay que esperar entre dos intentos.
 *
 * Lógica pura. Regula lo espontáneo; los encargos se dicen en cualquier nivel.
 * Sacar un apunte (`date` y `topic`) entra con `normal` (ADR 0037 §5), y
 * opinar y proponer (`opinion`, `break` e `improve`), también (IN-9).
 * Los números son los del ADR, un punto de partida que se afina con el uso
 * desde la configuración (`initiative.min_interval_minutes` e
 * `initiative.kinds`). Sobre `off` no manda nada.
 */

import {
  SPONTANEOUS_KINDS,
  type InitiativeLevel,
  type SpontaneousKind,
} from '@proyecto-shiro/core';
import type { InitiativeSettings } from '@proyecto-shiro/core/node';

const MINUTE_MS = 60_000;
/** Lo que Shiro empieza con `normal` y con `high`: cambia la frecuencia, no los tipos. */
const TALKATIVE_KINDS = [
  'greeting',
  'return',
  'silence',
  'date',
  'topic',
  'opinion',
  'break',
  'improve',
] as const satisfies readonly SpontaneousKind[];
const LEVEL_DEFAULTS = {
  off: { kinds: [] },
  low: { kinds: ['greeting'], minutes: 180 },
  normal: { kinds: TALKATIVE_KINDS, minutes: 60 },
  high: { kinds: TALKATIVE_KINDS, minutes: 20 },
} satisfies Record<InitiativeLevel, { kinds: readonly SpontaneousKind[]; minutes?: number }>;

export interface Regulation {
  level: InitiativeLevel;
  /** Los tipos de disparo espontáneo que deja pasar. Vacío con `off`. */
  kinds: ReadonlySet<SpontaneousKind>;
  /** Intervalo mínimo entre dos intentos espontáneos. Falta con `off`. */
  minIntervalMs?: number;
}

/** Lo que deja pasar un nivel, con el ajuste fino aplicado. */
export function regulate(
  level: InitiativeLevel,
  tuning: Pick<InitiativeSettings, 'min_interval_minutes' | 'kinds'>,
): Regulation {
  const defaults = LEVEL_DEFAULTS[level];
  const kinds = new Set<SpontaneousKind>(defaults.kinds);
  if (level === 'off') return { level, kinds };

  for (const kind of SPONTANEOUS_KINDS) {
    const enabled = tuning.kinds[kind];
    if (enabled === true) kinds.add(kind);
    if (enabled === false) kinds.delete(kind);
  }

  return {
    level,
    kinds,
    minIntervalMs: (tuning.min_interval_minutes ?? LEVEL_DEFAULTS[level].minutes) * MINUTE_MS,
  };
}
