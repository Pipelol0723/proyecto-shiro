import { describe, expect, it } from 'vitest';
import type { MemoryEntry, Note, OccasionKind } from '@proyecto-shiro/core';
import {
  formatOwnTurn,
  lastOwnComments,
  motiveKind,
  motiveOccasion,
  type Motive,
} from '../../../src/initiative/own-turn-context.js';

const note: Note = {
  id: 'a1',
  kind: 'topic',
  text: 'Iba a probar la voz nueva',
  state: 'open',
  yearly: false,
  importance: 'normal',
  sourceIds: [],
  createdAt: '2026-12-01T12:00:00Z',
  updatedAt: '2026-12-01T12:00:00Z',
  raiseCount: 0,
};
const today = '2026-12-08';
const heading = 'Turno propio (lo abres tú; nadie te ha escrito):';
const instructions = [
  '- Si ahora no tienes nada que merezca la pena decir, calla: responde con "silent" en true y deja "text" vacío.',
  '- Si hablas, sé breve y no repitas lo que ya dijiste por tu cuenta.',
];

describe('formatOwnTurn', () => {
  it.each<[OccasionKind, string]>([
    ['greeting', 'el usuario acaba de abrir la app'],
    ['return', 'el usuario vuelve tras un rato sin estar'],
    ['silence', 'hace rato que nadie dice nada'],
  ])('explica el motivo de %s sin comentarios previos', (kind, reason) => {
    expect(formatOwnTurn({ motive: kind, ownComments: [], today })).toBe(
      [heading, `- Motivo: ${reason}.`, ...instructions].join('\n'),
    );
  });

  it('incluye los comentarios previos entre comillas angulares', () => {
    expect(
      formatOwnTurn({ motive: 'silence', ownComments: ['Buenos días', 'Qué calma'], today }),
    ).toBe(
      [
        heading,
        '- Motivo: hace rato que nadie dice nada.',
        '- Lo último que dijiste por tu cuenta: «Buenos días»; «Qué calma».',
        ...instructions,
      ].join('\n'),
    );
  });
});

describe('motivo con apunte', () => {
  it.each([
    ['return', 'return', 'return'],
    [{ occasion: 'greeting', note }, 'topic', 'greeting'],
    [{ occasion: 'silence', note: { ...note, kind: 'date' } }, 'date', 'silence'],
  ] satisfies [Motive, string, OccasionKind][])(
    'distingue el disparo %j de su ocasión',
    (motive, kind, occasion) => {
      expect(motiveKind(motive)).toBe(kind);
      expect(motiveOccasion(motive)).toBe(occasion);
    },
  );

  it.each([
    {
      apunte: 'fecha de hoy',
      fields: { kind: 'date', dueOn: '2026-12-08', text: 'Tiene un examen de cálculo' },
      reason: 'tienes apuntada una fecha que es hoy: no sabes si ya pasó o si aún falta.',
      line: 'Fecha, martes 8 de diciembre (hoy): Tiene un examen de cálculo',
      comments: ['Buenos días'],
    },
    {
      apunte: 'fecha de ayer',
      fields: { kind: 'date', dueOn: '2026-12-07', text: 'Tenía un examen de cálculo' },
      reason: 'tienes apuntada una fecha que ya pasó: pregunta cómo salió.',
      line: 'Fecha, lunes 7 de diciembre (ayer): Tenía un examen de cálculo',
      comments: [],
    },
    {
      apunte: 'tema',
      fields: {},
      reason: 'tienes apuntado un tema que quedó a medias: retómalo.',
      line: 'Tema: Iba a probar la voz nueva',
      comments: [],
    },
  ] satisfies {
    apunte: string;
    fields: Partial<Note>;
    reason: string;
    line: string;
    comments: string[];
  }[])('explica cómo sacar el apunte de $apunte', ({ fields, reason, line, comments }) => {
    expect(
      formatOwnTurn({
        motive: { occasion: 'greeting', note: { ...note, ...fields } },
        ownComments: comments,
        today,
      }),
    ).toBe(
      [
        heading,
        `- Motivo: el usuario acaba de abrir la app, y ${reason}`,
        `- Tu apunte: ${line}`,
        ...(comments.length === 0 ? [] : ['- Lo último que dijiste por tu cuenta: «Buenos días».']),
        '- Si ya no viene a cuento, o ya se habló de ello, calla: responde con "silent" en true y deja "text" vacío.',
        '- Si hablas, sé breve, saca solo ese apunte con tus palabras y no repitas lo que ya dijiste por tu cuenta.',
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
