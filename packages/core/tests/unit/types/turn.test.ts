import { describe, expect, it } from 'vitest';
import { isTurnTrigger, turnTrigger } from '../../../src/types/turn.js';
import type { TurnTrigger } from '../../../src/types/turn.js';

const triggers: TurnTrigger[] = [
  { kind: 'greeting', sense: 'app' },
  { kind: 'return', sense: 'app' },
  { kind: 'silence', sense: 'clock' },
];

describe('turnTrigger', () => {
  it.each(triggers)('da el sentido de $kind', (trigger) => {
    expect(turnTrigger(trigger.kind)).toEqual(trigger);
  });
});

describe('isTurnTrigger', () => {
  it.each(triggers)('acepta el disparo $kind', (trigger) => {
    expect(isTurnTrigger(trigger)).toBe(true);
  });

  it('acepta campos adicionales', () => {
    expect(isTurnTrigger({ kind: 'greeting', sense: 'app', extra: true })).toBe(true);
  });

  it.each([
    null,
    'greeting',
    { kind: 'unknown', sense: 'app' },
    { kind: 'toString', sense: 'app' },
    { kind: 'silence', sense: 'app' },
  ])('rechaza %j', (value) => {
    expect(isTurnTrigger(value)).toBe(false);
  });
});
