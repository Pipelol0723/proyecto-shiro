import type { Note } from '@proyecto-shiro/core';
import { describe, expect, it } from 'vitest';
import { formatNoteLine, formatTurnNotes, pickTurnNotes } from '../../../src/notes/turn-notes.js';

const today = '2026-12-07';
const timestamp = '2026-12-01T12:00:00.000Z';
const heading =
  'Apuntes tuyos sobre lo pendiente con el usuario (tenlos presentes; no los saques si no vienen a cuento):';

function note(id: string, fields: Partial<Note> = {}): Note {
  return {
    id,
    kind: 'topic',
    text: id,
    state: 'open',
    yearly: false,
    importance: 'normal',
    sourceIds: [],
    createdAt: timestamp,
    updatedAt: timestamp,
    raiseCount: 0,
    ...fields,
  };
}

describe('pickTurnNotes', () => {
  it('prioriza las fechas cercanas dentro de ambos límites, incluida una anual ya pasada', () => {
    const notes = [
      note('ocho días', { kind: 'date', dueOn: '2026-12-15' }),
      note('tema importante', { importance: 'high' }),
      note('tres días atrás', { kind: 'date', dueOn: '2026-12-04', importance: 'low' }),
      note('siete días', { kind: 'date', dueOn: '2026-12-14' }),
      note('hoy', { kind: 'date', dueOn: today, importance: 'high' }),
      note('anual de hace dos días', {
        kind: 'date',
        dueOn: '2022-12-05',
        yearly: true,
        importance: 'low',
      }),
      note('cerrado', { kind: 'date', dueOn: today, state: 'closed' }),
      note('descartado', { state: 'dropped', importance: 'high' }),
    ];

    expect(pickTurnNotes(notes, today, notes.length).map(({ id }) => id)).toEqual([
      'anual de hace dos días',
      'hoy',
      'siete días',
      'tema importante',
      'ocho días',
      'tres días atrás',
    ]);
  });

  it('desempata las fechas del mismo día por importancia y el resto por importancia y cambio', () => {
    const notes = [
      note('fecha baja', { kind: 'date', dueOn: today, importance: 'low' }),
      note('fecha normal', { kind: 'date', dueOn: today }),
      note('tema anterior'),
      note('tema reciente', { updatedAt: '2026-12-06T12:00:00.000Z' }),
      note('fecha alta', { kind: 'date', dueOn: today, importance: 'high' }),
      note('tema importante', { importance: 'high' }),
    ];

    expect(pickTurnNotes(notes, today, notes.length).map(({ id }) => id)).toEqual([
      'fecha alta',
      'fecha normal',
      'fecha baja',
      'tema importante',
      'tema reciente',
      'tema anterior',
    ]);
  });

  it('limita la selección a cinco por defecto y admite un tope distinto', () => {
    const notes = Array.from({ length: 6 }, (_, index) => note(String(index)));

    expect(pickTurnNotes(notes, today)).toEqual(notes.slice(0, 5));
    expect(pickTurnNotes(notes, today, 2)).toEqual(notes.slice(0, 2));
    expect(pickTurnNotes(notes, today, 0)).toEqual([]);
    expect(pickTurnNotes(notes, today, -1)).toEqual([]);
  });
});

describe('formatNoteLine', () => {
  it('formatea una fecha y un tema sin guion inicial', () => {
    const date = note('Tiene un examen', { kind: 'date', dueOn: '2026-12-11' });
    expect(formatNoteLine(date, today)).toBe(
      'Fecha, viernes 11 de diciembre (en 4 días): Tiene un examen',
    );
    expect(formatNoteLine(note('Iba a probar la voz nueva'), today)).toBe(
      'Tema: Iba a probar la voz nueva',
    );
  });
});

describe('formatTurnNotes', () => {
  it('devuelve una cadena vacía para una lista vacía', () => {
    expect(formatTurnNotes([], today)).toBe('');
  });

  it('escribe el rótulo y una línea por apunte en el orden recibido', () => {
    const notes = [
      note('Tiene un examen', { kind: 'date', dueOn: '2026-12-11' }),
      note('Su cumpleaños', { kind: 'date', dueOn: '2020-12-07', yearly: true }),
      note('Iba a probar la voz nueva y a contarme qué tal'),
      note('Preguntarle por el viaje', { dueOn: '2026-12-20' }),
      note('Retomar el tema', { dueOn: today }),
      note('Preguntarle cómo\r\nle fue', { dueOn: '2026-12-06' }),
    ];

    expect(formatTurnNotes(notes, today)).toBe(
      [
        heading,
        '- Fecha, viernes 11 de diciembre (en 4 días): Tiene un examen',
        '- Fecha, lunes 7 de diciembre (hoy), cada año: Su cumpleaños',
        '- Tema: Iba a probar la voz nueva y a contarme qué tal',
        '- Tema (no antes del domingo 20 de diciembre): Preguntarle por el viaje',
        '- Tema: Retomar el tema',
        '- Tema: Preguntarle cómo le fue',
      ].join('\n'),
    );
  });

  it.each([
    ['2026-12-08', 'martes 8 de diciembre (mañana)'],
    ['2026-12-06', 'domingo 6 de diciembre (ayer)'],
    ['2026-12-05', 'sábado 5 de diciembre (hace 2 días)'],
    ['2027-01-03', 'domingo 3 de enero de 2027 (en 27 días)'],
  ])('escribe la fecha %s como «%s»', (dueOn, dateLabel) => {
    const date = note('El examen', { kind: 'date', dueOn });

    expect(formatTurnNotes([date], today)).toBe(`${heading}\n- Fecha, ${dateLabel}: El examen`);
  });
});
