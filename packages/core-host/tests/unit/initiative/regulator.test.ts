import { describe, expect, it } from 'vitest';
import type { InitiativeLevel, SpontaneousKind } from '@proyecto-shiro/core';
import { regulate } from '../../../src/initiative/regulator.js';

describe('regulate', () => {
  it.each<[InitiativeLevel, SpontaneousKind[], number | undefined]>([
    ['off', [], undefined],
    ['low', ['greeting'], 3 * 60 * 60_000],
    ['normal', ['greeting', 'return', 'silence', 'date', 'topic'], 60 * 60_000],
    ['high', ['greeting', 'return', 'silence', 'date', 'topic'], 20 * 60_000],
  ])('aplica los valores del nivel %s', (level, kinds, minIntervalMs) => {
    const result = regulate(level, { kinds: {} });
    expect(result.level).toBe(level);
    expect(result.kinds).toEqual(new Set(kinds));
    expect(result.minIntervalMs).toBe(minIntervalMs);
  });

  it('ignora el ajuste fino con off', () => {
    expect(regulate('off', { kinds: { greeting: true }, min_interval_minutes: 5 })).toStrictEqual({
      level: 'off',
      kinds: new Set(),
    });
  });

  it('añade y quita tipos de disparo según sus interruptores', () => {
    const result = regulate('low', { kinds: { greeting: false, silence: true } });
    expect(result.kinds).toEqual(new Set(['silence']));
  });

  it('deja sacar las fechas con poca iniciativa si su interruptor lo pide (ADR 0037 §5)', () => {
    const result = regulate('low', { kinds: { date: true } });
    expect(result.kinds).toEqual(new Set(['greeting', 'date']));
  });

  it('deja de retomar temas si su interruptor lo apaga', () => {
    const result = regulate('normal', { kinds: { topic: false } });
    expect(result.kinds).toEqual(new Set(['greeting', 'return', 'silence', 'date']));
  });

  it('sustituye el intervalo del nivel por el ajuste fino', () => {
    const result = regulate('high', { kinds: {}, min_interval_minutes: 7.5 });
    expect(result.minIntervalMs).toBe(450_000);
  });
});
