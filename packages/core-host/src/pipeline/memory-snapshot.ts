/**
 * Lo que viaja al cliente en `memory:snapshot`.
 *
 * El historial sale de SQLite, que guarda la metadata de cada turno. La de
 * los turnos `tool` lleva los argumentos enteros de la herramienta (el
 * contenido de un archivo escrito, por ejemplo) y su salida: de ahí solo sale
 * el informe de la acción (`tool-report.ts`), que es lo que enseña el hilo.
 * Una sesión de self-dev viaja sin metadata.
 */

import type { MemoryEntry } from '@proyecto-shiro/core';
import { toToolReport } from './tool-report.js';

export function toSnapshotEntries(entries: readonly MemoryEntry[]): MemoryEntry[] {
  return entries.map((entry) => {
    if (entry.role !== 'tool' || entry.metadata === undefined) return entry;
    const report = toToolReport(entry.metadata);
    return {
      id: entry.id,
      role: entry.role,
      text: entry.text,
      timestamp: entry.timestamp,
      userId: entry.userId,
      ...(report !== undefined ? { metadata: { kind: 'tool', ...report } } : {}),
    };
  });
}
