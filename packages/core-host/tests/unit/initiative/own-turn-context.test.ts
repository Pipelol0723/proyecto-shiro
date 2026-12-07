import { describe, expect, it } from 'vitest';
import type { MemoryEntry, SpontaneousKind } from '@proyecto-shiro/core';
import { formatOwnTurn, lastOwnComments } from '../../../src/initiative/own-turn-context.js';

const heading = 'Turno propio (lo abres tú; nadie te ha escrito):';
const instructions = [
  '- Si ahora no tienes nada que merezca la pena decir, calla: responde con "silent" en true y deja "text" vacío.',
  '- Si hablas, sé breve y no repitas lo que ya dijiste por tu cuenta.',
];

describe('formatOwnTurn', () => {
  it.each<[SpontaneousKind, string]>([
    ['greeting', 'el usuario acaba de abrir la app'],
    ['return', 'el usuario vuelve tras un rato sin estar'],
    ['silence', 'hace rato que nadie dice nada'],
  ])('explica el motivo de %s sin comentarios previos', (kind, reason) => {
    expect(formatOwnTurn({ kind, ownComments: [] })).toBe(
      [heading, `- Motivo: ${reason}.`, ...instructions].join('\n'),
    );
  });

  it('incluye los comentarios previos entre comillas angulares', () => {
    expect(formatOwnTurn({ kind: 'silence', ownComments: ['Buenos días', 'Qué calma'] })).toBe(
      [
        heading,
        '- Motivo: hace rato que nadie dice nada.',
        '- Lo último que dijiste por tu cuenta: «Buenos días»; «Qué calma».',
        ...instructions,
      ].join('\n'),
    );
  });
});

describe('lastOwnComments', () => {
  it('devuelve solo los tres últimos comentarios propios en orden', () => {
    const own = { origin: 'shiro' };
    const entries: Pick<MemoryEntry, 'role' | 'text' | 'metadata'>[] = [
      { role: 'assistant', text: 'Primero', metadata: own },
      { role: 'assistant', text: 'Segundo', metadata: own },
      { role: 'user', text: 'Pregunta', metadata: own },
      { role: 'assistant', text: 'Respuesta normal' },
      { role: 'assistant', text: 'Tercero', metadata: own },
      { role: 'assistant', text: 'Aviso', metadata: { origin: 'system' } },
      { role: 'tool', text: 'Acción', metadata: own },
      { role: 'assistant', text: 'Cuarto', metadata: own },
      // Un recordatorio no es algo que dijera «por su cuenta»: se lo pidieron.
      {
        role: 'assistant',
        text: 'Recordatorio',
        metadata: { origin: 'shiro', trigger: { kind: 'reminder', sense: 'clock' } },
      },
    ];
    const recent = entries.map((entry, index) => ({
      ...entry,
      id: String(index),
      userId: 'me',
      timestamp: '2026-12-05T12:00:00.000Z',
    }));

    expect(lastOwnComments(recent)).toEqual(['Segundo', 'Tercero', 'Cuarto']);
  });
});
