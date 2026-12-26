/**
 * Una acción de Shiro contada para el dueño (ADR 0022, nota del 2026-12-25):
 * lo justo para una fila en el hilo. Ni los argumentos enteros ni la salida.
 */
export interface ToolReport {
  /** Id de la herramienta (p. ej. `fs:write`). */
  toolId: string;
  /**
   * Sobre qué fue: la ruta de un archivo, la orden, el texto de un
   * recordatorio… En una línea y recortado. Falta si la acción no lo dice.
   */
  subject?: string;
  /** `false` si falló o si no llegó a hacerse. */
  ok: boolean;
  /**
   * `true` o `false` en las herramientas que piden permiso; `null` en las que
   * no. `false` es que no lo tuvo: por rechazo, porque se pasó el plazo o
   * porque el turno se fue.
   */
  approved: boolean | null;
}
