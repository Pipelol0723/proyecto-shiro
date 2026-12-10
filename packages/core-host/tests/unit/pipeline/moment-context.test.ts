import { describe, expect, it } from 'vitest';
import { formatMoment } from '../../../src/pipeline/moment-context.js';

const now = new Date('2026-12-04T05:12:00.000Z');
const timeZone = 'America/Bogota';
const moment =
  'Datos del momento (tenlos en cuenta; no los menciones si no vienen a cuento):\n' +
  '- Ahora: viernes, 4 de diciembre de 2026, 00:12.';

describe('formatMoment', () => {
  it('formatea el día sin cero y la medianoche en la zona indicada', () => {
    expect(formatMoment({ now, timeZone })).toBe(moment);
  });

  it.each([
    [0, 'menos de un minuto'],
    [59, 'menos de un minuto'],
    [60, '1 minuto'],
    [59 * 60, '59 minutos'],
    [59 * 60 + 59, '59 minutos'],
    [60 * 60, '1 hora'],
    [3 * 60 * 60 + 59, '3 horas'],
    [23 * 60 * 60, '23 horas'],
    [24 * 60 * 60, '1 día'],
    [2 * 24 * 60 * 60 + 59, '2 días'],
  ])('con %i segundos transcurridos dice «hace %s»', (seconds, elapsed) => {
    const lastOwnerMessageAt = new Date(now.getTime() - seconds * 1_000);
    expect(formatMoment({ now, timeZone, lastOwnerMessageAt })).toBe(
      `${moment}\n- Último mensaje del usuario: hace ${elapsed}.`,
    );
  });

  it('añade lo que cuentan los sentidos, cada uno en su renglón, al final', () => {
    const lastOwnerMessageAt = new Date(now.getTime() - 60_000);
    const senses = ['En el equipo: tiene delante el editor.', 'Suena música.'];
    expect(formatMoment({ now, timeZone, lastOwnerMessageAt, senses })).toBe(
      `${moment}\n- Último mensaje del usuario: hace 1 minuto.\n` +
        '- En el equipo: tiene delante el editor.\n- Suena música.',
    );
    expect(formatMoment({ now, timeZone, senses })).toBe(
      `${moment}\n- En el equipo: tiene delante el editor.\n- Suena música.`,
    );
  });

  it('un sentido no puede abrir otro renglón ni dejar uno vacío', () => {
    const senses = ['uno\ndos\r\n  tres  ', '', ' \n '];
    expect(formatMoment({ now, timeZone, senses })).toBe(`${moment}\n- uno dos tres`);
  });

  it('con la lista de sentidos vacía queda como sin ella', () => {
    expect(formatMoment({ now, timeZone, senses: [] })).toBe(moment);
  });

  it.each([
    ['ausente', undefined],
    ['inválida', new Date(NaN)],
    ['futura', new Date(now.getTime() + 1)],
  ])('omite el último mensaje con fecha %s', (_name, lastOwnerMessageAt) => {
    expect(formatMoment({ now, timeZone, lastOwnerMessageAt })).toBe(moment);
  });
});
