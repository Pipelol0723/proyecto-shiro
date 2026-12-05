/** Niveles del regulador de la iniciativa (ADR 0036 §8). */
export const INITIATIVE_LEVELS = ['off', 'low', 'normal', 'high'] as const;
export type InitiativeLevel = (typeof INITIATIVE_LEVELS)[number];

export function isInitiativeLevel(value: unknown): value is InitiativeLevel {
  return INITIATIVE_LEVELS.some((level) => level === value);
}
