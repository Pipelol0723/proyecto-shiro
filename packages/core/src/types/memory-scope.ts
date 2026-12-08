/**
 * Ámbitos de la memoria (ADR 0037 §6). Cada turno tiene uno, que fija el
 * servidor al aceptarlo: ni el modelo ni el texto del mensaje lo deciden.
 * Un turno `private` lee los dos almacenes y guarda en el privado; uno
 * `public` solo conoce el almacén público.
 */
export const MEMORY_SCOPES = ['private', 'public'] as const;

export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export function isMemoryScope(value: unknown): value is MemoryScope {
  return MEMORY_SCOPES.some((scope) => scope === value);
}
