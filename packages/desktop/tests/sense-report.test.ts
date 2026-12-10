import { describe, expect, it } from 'vitest';
import { readSenseReport } from '../src/state/sense-report';

const facts = { active: true, idle_minutes: 0, program: 'Visual Studio Code', kind: 'work' };

describe('readSenseReport', () => {
  it('lee un anuncio con datos', () => {
    expect(readSenseReport({ id: 'computer', status: 'ok', facts, userId: 'default' })).toEqual({
      id: 'computer',
      status: 'ok',
      facts,
    });
  });

  it.each(['unknown', 'failing', 'ok'] as const)('lee un anuncio sin datos en %s', (status) => {
    expect(readSenseReport({ id: 'computer', status, userId: 'default' })).toEqual({
      id: 'computer',
      status,
    });
  });

  it('solo hay datos con el sentido en ok', () => {
    expect(readSenseReport({ id: 'computer', status: 'failing', facts })).toEqual({
      id: 'computer',
      status: 'failing',
    });
  });

  it.each([
    ['un texto', 'computer'],
    ['una lista', [facts]],
    ['un dato que es un objeto', { ...facts, program: { name: 'x' } }],
    ['un dato que no es un número de verdad', { ...facts, idle_minutes: Number.NaN }],
    ['un texto demasiado largo', { ...facts, program: 'x'.repeat(81) }],
    ['demasiados datos', Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`f${i}`, i]))],
  ])('con unos datos que son %s se queda con el estado', (_what, bad) => {
    expect(readSenseReport({ id: 'computer', status: 'ok', facts: bad })).toEqual({
      id: 'computer',
      status: 'ok',
    });
  });

  it.each([
    ['nada', undefined],
    ['un texto', 'computer'],
    ['un sentido sin nombre', { id: '', status: 'ok' }],
    ['un nombre que no es texto', { id: 7, status: 'ok' }],
    ['un nombre demasiado largo', { id: 'x'.repeat(41), status: 'ok' }],
    ['un estado que no conoce', { id: 'computer', status: 'asleep' }],
    ['un anuncio sin estado', { id: 'computer' }],
  ])('no entiende %s', (_what, value) => {
    expect(readSenseReport(value)).toBeUndefined();
  });
});
