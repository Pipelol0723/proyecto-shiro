import { describe, expect, it } from 'vitest';
import { obsIsStreaming, readSenseReport } from '../src/state/sense-report';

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
    ['un número fuera de la cuenta', { ...facts, idle_minutes: 1e300 }],
    ['un dato con un nombre demasiado largo', { ...facts, ['x'.repeat(41)]: true }],
  ])('con unos datos que son %s se queda con el estado', (_what, bad) => {
    expect(readSenseReport({ id: 'computer', status: 'ok', facts: bad })).toEqual({
      id: 'computer',
      status: 'ok',
    });
  });

  it('un dato llamado __proto__ es un dato más y no toca el prototipo', () => {
    // Así llega de un JSON: como propiedad propia, no como prototipo.
    const bad: unknown = JSON.parse('{"__proto__": "x", "program": "Zoom"}');
    const report = readSenseReport({ id: 'computer', status: 'ok', facts: bad });
    expect(Object.getPrototypeOf(report?.facts)).toBe(Object.prototype);
    expect(Object.entries(report?.facts ?? {})).toEqual([
      ['__proto__', 'x'],
      ['program', 'Zoom'],
    ]);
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

describe('obsIsStreaming', () => {
  const streaming = { streaming: true, scene: 'none' };

  it('dice que sí solo con el sentido de OBS en marcha y emitiendo', () => {
    expect(obsIsStreaming([{ id: 'obs', status: 'ok', facts: streaming }])).toBe(true);
    expect(
      obsIsStreaming([
        { id: 'computer', status: 'ok', facts: {} },
        { id: 'obs', status: 'ok', facts: streaming },
      ]),
    ).toBe(true);
  });

  it.each([
    ['sin sentidos', []],
    [
      'sin emitir',
      [{ id: 'obs', status: 'ok' as const, facts: { ...streaming, streaming: false } }],
    ],
    ['sin datos', [{ id: 'obs', status: 'ok' as const }]],
    [
      'con un dato que no es un sí',
      [{ id: 'obs', status: 'ok' as const, facts: { streaming: 'true' } }],
    ],
    [
      'con otro sentido que diga lo mismo',
      [{ id: 'mail', status: 'ok' as const, facts: streaming }],
    ],
  ])('dice que no %s', (_what, senses) => {
    expect(obsIsStreaming(senses)).toBe(false);
  });
});
