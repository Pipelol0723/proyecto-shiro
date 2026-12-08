/**
 * Modos de actividad del dueño (ADR 0035 §3): nada especial, jugando o en
 * directo. Lo pone él desde la app. Cuáles hacen público un turno lo dice un
 * ajuste de la memoria (ADR 0037 §6).
 */
export const ACTIVITY_MODES = ['none', 'gaming', 'streaming'] as const;

export type ActivityMode = (typeof ACTIVITY_MODES)[number];

export function isActivityMode(value: unknown): value is ActivityMode {
  return ACTIVITY_MODES.some((mode) => mode === value);
}
