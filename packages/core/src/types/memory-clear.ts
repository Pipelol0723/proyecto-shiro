/**
 * Borrar la memoria a petición del dueño (P-11b; nota 2026-11-28 del ADR 0017).
 *
 * Viaja por el bus en dos pasos: el cliente pide el recuento de un alcance
 * (`memory:clear-preview`), el servidor contesta cuántos turnos serían y da
 * una ficha (`memory:clear-previewed`), y solo con esa ficha se borra
 * (`memory:clear` → `memory:cleared`).
 */

/**
 * Qué parte de la conversación se pide borrar. El servidor traduce cada
 * alcance a un instante con su propio reloj: `today` empieza a medianoche,
 * `week` son los siete días anteriores y `all` no tiene principio.
 */
export const MEMORY_CLEAR_SCOPES = ['today', 'week', 'all'] as const;

export type MemoryClearScope = (typeof MEMORY_CLEAR_SCOPES)[number];

/** `true` si el valor es uno de los alcances de la lista cerrada. */
export function isMemoryClearScope(value: unknown): value is MemoryClearScope {
  return typeof value === 'string' && (MEMORY_CLEAR_SCOPES as readonly string[]).includes(value);
}

/**
 * Por qué no se hizo un borrado que se pidió confirmar:
 * - `unknown-token`: la ficha no es la del último recuento, o ya se usó.
 * - `expired`: la ficha caducó. Hay que pedir el recuento otra vez.
 * - `failed`: la ficha valía, pero borrar falló. Puede haberse borrado parte.
 * - `public-mode`: el dueño tiene puesto un modo público y con él no se
 *   cuenta ni se borra nada (ADR 0037 §9). También contesta así un recuento.
 */
export type MemoryClearRejection = 'unknown-token' | 'expired' | 'failed' | 'public-mode';
