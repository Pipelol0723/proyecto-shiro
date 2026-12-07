import { describe, expect, it } from 'vitest';
import {
  SPONTANEOUS_KINDS,
  isOwnTurnEntry,
  isTurnTrigger,
  turnTrigger,
} from '../../../src/types/turn.js';
import type { TurnTrigger } from '../../../src/types/turn.js';

const triggers: TurnTrigger[] = [
  { kind: 'greeting', sense: 'app' },
  { kind: 'return', sense: 'app' },
  { kind: 'silence', sense: 'clock' },
  { kind: 'reminder', sense: 'clock' },
];

describe('turnTrigger', () => {
  it.each(triggers)('da el sentido de $kind', (trigger) => {
    expect(turnTrigger(trigger.kind)).toEqual(trigger);
  });
});

describe('SPONTANEOUS_KINDS', () => {
  it('lleva los disparos que empieza Shiro, no los encargos', () => {
    expect(SPONTANEOUS_KINDS).toEqual(['greeting', 'return', 'silence']);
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

describe('isOwnTurnEntry', () => {
  it('reconoce una respuesta con origen shiro', () => {
    expect(isOwnTurnEntry({ role: 'assistant', metadata: { origin: 'shiro' } })).toBe(true);
  });

  it('no marca una respuesta sin metadatos', () => {
    expect(isOwnTurnEntry({ role: 'assistant' })).toBe(false);
  });

  it.each(['user', 'system'])('no marca una respuesta con origen %s', (origin) => {
    expect(isOwnTurnEntry({ role: 'assistant', metadata: { origin } })).toBe(false);
  });

  it.each(['user', 'tool'] as const)('no marca una entrada de rol %s', (role) => {
    expect(isOwnTurnEntry({ role, metadata: { origin: 'shiro' } })).toBe(false);
  });
});
