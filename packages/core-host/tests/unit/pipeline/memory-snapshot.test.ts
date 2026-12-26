/**
 * Lo que viaja al cliente en `memory:snapshot` (revisión de P-10).
 *
 * Con el historial saliendo de SQLite, los turnos `tool` llegan con su
 * metadata: argumentos enteros y salida de la herramienta. El hilo solo
 * enseña qué se hizo y sobre qué, así que solo eso viaja.
 */

import { describe, expect, it } from 'vitest';
import type { MemoryEntry } from '@proyecto-shiro/core';
import { toSnapshotEntries } from '../../../src/pipeline/memory-snapshot.js';

const base = { timestamp: '2026-05-29T12:00:00.000Z', userId: 'me' };

describe('toSnapshotEntries', () => {
  it('los turnos de conversación viajan enteros, con su metadata', () => {
    const entries: MemoryEntry[] = [
      { ...base, id: 'u', role: 'user', text: 'hola' },
      { ...base, id: 'a', role: 'assistant', text: 'hola tú', metadata: { emotion: 'happy' } },
    ];
    expect(toSnapshotEntries(entries)).toEqual(entries);
  });

  it('de un turno tool viaja qué se hizo y sobre qué: ni argumentos ni salida', () => {
    const tool: MemoryEntry = {
      ...base,
      id: 't',
      role: 'tool',
      // El texto que se guarda lleva parte de los argumentos y de la salida.
      text: 'Ejecuté fs:write con {"path":"notas.txt","content":"xxx"}. Resultado: hecho',
      metadata: {
        kind: 'tool',
        toolId: 'fs:write',
        args: { path: 'notas.txt', content: 'x'.repeat(10_000) },
        result: { ok: true, output: 'hecho' },
        approved: true,
      },
    };

    const [sent] = toSnapshotEntries([tool]);

    expect(sent).toEqual({
      ...base,
      id: 't',
      role: 'tool',
      text: '',
      metadata: {
        kind: 'tool',
        toolId: 'fs:write',
        subject: 'notas.txt',
        ok: true,
        approved: true,
      },
    });
    // El turno guardado no se toca.
    expect(tool.metadata).toHaveProperty('args');
  });

  it('de una sesión de self-dev, o de una forma que no conoce, no viaja nada de lo que hizo', () => {
    const selfdev: MemoryEntry = {
      ...base,
      id: 's',
      role: 'tool',
      text: 'Trabajé en el chat',
      metadata: { kind: 'selfdev', topic: 'el chat', ok: true, summary: 'largo' },
    };

    expect(toSnapshotEntries([selfdev])).toEqual([{ ...base, id: 's', role: 'tool', text: '' }]);
  });
});
