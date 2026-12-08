import type { Note, SpontaneousKind } from '@proyecto-shiro/core';
import { describe, expect, it } from 'vitest';
import { isDue, pickDueNote } from '../../../src/notes/due-notes.js';

const today = '2026-12-08';
const now = new Date(2026, 11, 8, 10);
const kinds = new Set<SpontaneousKind>(['date', 'topic']);
const situation = { now, kinds };

function note(fields: Partial<Note> = {}): Note {
  const timestamp = new Date(2026, 11, 1, 10).toISOString();
  return {
    id: 'apunte',
    kind: 'topic',
    text: 'Algo pendiente',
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

describe('isDue', () => {
  it('ignora los apuntes cerrados y los tipos que el regulador no permite', () => {
    const topicsOnly = { now, kinds: new Set<SpontaneousKind>(['topic']) };
    expect(isDue(note({ state: 'closed' }), situation)).toBe(false);
    expect(isDue(note({ kind: 'date', dueOn: today }), topicsOnly)).toBe(false);
    expect(isDue(note(), topicsOnly)).toBe(true);
  });

  it('deja pasar una fecha en su día y los dos siguientes', () => {
    const date = note({ kind: 'date', dueOn: today });

    expect(isDue(date, { ...situation, now: new Date(2026, 11, 7, 10) })).toBe(false);
    expect(isDue(date, situation)).toBe(true);
    expect(isDue(date, { ...situation, now: new Date(2026, 11, 9, 10) })).toBe(true);
    expect(isDue(date, { ...situation, now: new Date(2026, 11, 10, 10) })).toBe(true);
    expect(isDue(date, { ...situation, now: new Date(2026, 11, 11, 10) })).toBe(false);
  });

  it('ignora un apunte de fecha sin día', () => {
    expect(isDue(note({ kind: 'date' }), situation)).toBe(false);
  });

  it('saca una fecha una vez en su día y una vez después', () => {
    const tomorrow = new Date(2026, 11, 9, 10);
    const date = note({ kind: 'date', dueOn: today, raisedAt: now.toISOString(), raiseCount: 1 });
    const followedUp = { ...date, raisedAt: tomorrow.toISOString(), raiseCount: 2 };

    expect(isDue(date, situation)).toBe(false);
    expect(isDue(date, { ...situation, now: tomorrow })).toBe(true);
    expect(isDue(followedUp, { ...situation, now: tomorrow })).toBe(false);
    expect(isDue(followedUp, { ...situation, now: new Date(2026, 11, 10, 10) })).toBe(false);
  });

  it('vuelve a sacar una fecha anual que ya se sacó el año pasado', () => {
    const date = note({
      kind: 'date',
      dueOn: '2025-12-08',
      yearly: true,
      raisedAt: new Date(2025, 11, 8, 10).toISOString(),
      raiseCount: 2,
    });

    expect(isDue(date, situation)).toBe(true);
  });

  it('espera doce horas desde el último cambio de un tema sin día', () => {
    const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();

    expect(isDue(note({ updatedAt: hoursAgo(11) }), situation)).toBe(false);
    expect(isDue(note({ updatedAt: hoursAgo(12) }), situation)).toBe(true);
  });

  it('respeta el día del tema aunque su último cambio sea antiguo o reciente', () => {
    expect(isDue(note({ dueOn: '2026-12-09' }), situation)).toBe(false);
    const updatedAt = new Date(now.getTime() - 3_600_000).toISOString();
    expect(isDue(note({ dueOn: today, updatedAt }), situation)).toBe(true);
  });

  it('espera tres días de calendario para volver a sacar un tema y se detiene a las dos veces', () => {
    const raisedAt = new Date(2026, 11, 5, 23).toISOString();
    const topic = note({ raisedAt, raiseCount: 1 });

    expect(isDue(topic, { ...situation, now: new Date(2026, 11, 7, 10) })).toBe(false);
    expect(isDue(topic, situation)).toBe(true);
    expect(isDue({ ...topic, raiseCount: 2 }, situation)).toBe(false);
  });

  it('vuelve a mirar el apunte el día en que termina el aplazamiento', () => {
    const topic = note();
    const deferred = { ...situation, deferrals: { [topic.id]: '2026-12-09' } };

    expect(isDue(topic, deferred)).toBe(false);
    expect(isDue(topic, { ...deferred, now: new Date(2026, 11, 9, 10) })).toBe(true);
  });
});

describe('pickDueNote', () => {
  it('elige una fecha antes que un tema de importancia alta', () => {
    const date = note({ id: 'fecha', kind: 'date', dueOn: today, importance: 'low' });
    const topic = note({ id: 'tema', importance: 'high' });

    expect(pickDueNote([topic, date], situation)).toBe(date);
  });

  it('elige la fecha más importante y, a igualdad, la que se creó primero', () => {
    const low = note({ id: 'baja', kind: 'date', dueOn: today, importance: 'low' });
    const normal = note({ ...low, id: 'normal', importance: 'normal' });
    const recent = note({
      ...normal,
      id: 'reciente',
      createdAt: new Date(2026, 11, 2, 10).toISOString(),
    });

    expect(pickDueNote([low, recent], situation)).toBe(recent);
    expect(pickDueNote([recent, normal], situation)).toBe(normal);
  });

  it('devuelve undefined si todavía no le toca a ningún apunte', () => {
    expect(pickDueNote([note({ dueOn: '2026-12-09' })], situation)).toBeUndefined();
  });
});
