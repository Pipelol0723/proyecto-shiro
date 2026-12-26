/**
 * Lo que viaja al cliente en `memory:snapshot`.
 *
 * El historial sale de SQLite, que guarda la metadata de cada turno. La de
 * los turnos `tool` lleva los argumentos enteros de la herramienta (el
 * contenido de un archivo escrito, por ejemplo) y su salida: de ahí solo sale
 * el informe de la acción (`tool-report.ts`), que es lo que enseña el hilo.
 * Su texto tampoco viaja, porque repite parte de las dos cosas. Una sesión de
 * self-dev viaja sin nada de eso.
 */

import type { MemoryEntry } from '@proyecto-shiro/core';
import { toToolReport } from './tool-report.js';

export function toSnapshotEntries(entries: readonly MemoryEntry[]): MemoryEntry[] {
  return entries.map((entry) => {
    if (entry.role !== 'tool') return entry;
    const report = toToolReport(entry.metadata);
    return {
      id: entry.id,
      role: entry.role,
      text: '',
      timestamp: entry.timestamp,
      userId: entry.userId,
      ...(report !== undefined ? { metadata: { kind: 'tool', ...report } } : {}),
    };
  });
}
