import { describe, expect, it } from 'vitest';
import { addDays, isNoteDay, localDay, noteDay } from '../../../src/types/index.js';

describe('localDay', () => {
  it('usa el calendario local y rellena el mes y el día con ceros', () => {
    expect(localDay(new Date(2026, 0, 2, 0, 30))).toBe('2026-01-02');
    expect(localDay(new Date(2026, 0, 2, 23, 30))).toBe('2026-01-02');
  });
});

describe('isNoteDay', () => {
  it.each(['2026-12-07', '2028-02-29', '0000-02-29'])('acepta el día %s', (day) => {
    expect(isNoteDay(day)).toBe(true);
  });

  it.each(['2027-02-29', '2026-04-31', '2026-13-01', '2026-12-07T12:00:00Z', 20261207])(
    'rechaza %s como día de calendario',
    (value) => {
      expect(isNoteDay(value)).toBe(false);
    },
  );
});

describe('addDays', () => {
  it.each([
    ['2026-04-30', 1, '2026-05-01'],
    ['2026-12-31', 1, '2027-01-01'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2028-03-01', -2, '2028-02-28'],
    ['0099-12-31', 1, '0100-01-01'],
  ])('obtiene %s más %i días como %s', (day, offset, expected) => {
    expect(addDays(day, offset)).toBe(expected);
  });
});

describe('noteDay', () => {
  it.each([
    ['2026-03-05', '2026-03-07', '2026-03-05'],
    ['2026-03-05', '2026-03-08', '2027-03-05'],
    ['2026-12-31', '2028-01-02', '2027-12-31'],
    ['2026-12-31', '2028-01-03', '2028-12-31'],
    ['2028-02-29', '2029-01-10', '2029-02-28'],
    ['2028-02-29', '2032-01-10', '2032-02-29'],
    ['2028-02-29', '2031-03-03', '2032-02-29'],
    ['2028-02-29', '2026-01-10', '2028-02-29'],
  ])('resuelve la fecha anual %s vista desde %s como %s', (dueOn, today, expected) => {
    expect(noteDay(dueOn, true, today)).toBe(expected);
  });

  it('devuelve el día original de una fecha no anual aunque haya pasado', () => {
    expect(noteDay('2026-03-05', false, '2027-03-08')).toBe('2026-03-05');
  });

  it('respeta un plazo personalizado, incluido el último día', () => {
    expect(noteDay('2026-03-05', true, '2026-03-10', 5)).toBe('2026-03-05');
    expect(noteDay('2026-03-05', true, '2026-03-11', 5)).toBe('2027-03-05');
  });
});
