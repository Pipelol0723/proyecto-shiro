import { describe, expect, it } from 'vitest';
import {
  OCCASION_KINDS,
  PROPOSAL_KINDS,
  SPONTANEOUS_KINDS,
  isOwnTurnEntry,
  isReminderEntry,
  isTurnTrigger,
  turnTrigger,
} from '../../../src/types/turn.js';
import type { TurnTrigger } from '../../../src/types/turn.js';

const triggers: TurnTrigger[] = [
  { kind: 'greeting', sense: 'app' },
  { kind: 'return', sense: 'app' },
  { kind: 'silence', sense: 'clock' },
  { kind: 'reminder', sense: 'clock' },
  { kind: 'date', sense: 'memory' },
  { kind: 'topic', sense: 'memory' },
  { kind: 'opinion', sense: 'clock' },
  { kind: 'break', sense: 'app' },
  { kind: 'improve', sense: 'app' },
];

describe('turnTrigger', () => {
  it.each(triggers)('da el sentido de $kind', (trigger) => {
    expect(turnTrigger(trigger.kind)).toEqual(trigger);
  });
});

describe('SPONTANEOUS_KINDS', () => {
  it('lleva los disparos que empieza Shiro, no los encargos', () => {
    expect(SPONTANEOUS_KINDS).toEqual([
      'greeting',
      'return',
      'silence',
      'topic',
      'date',
      'opinion',
      'break',
      'improve',
    ]);
  });
});

describe('PROPOSAL_KINDS', () => {
  it('lleva opinar y proponer, que tienen momento propio y no son ocasiones', () => {
    expect(PROPOSAL_KINDS).toEqual(['opinion', 'break', 'improve']);
    const occasions: readonly string[] = OCCASION_KINDS;
    expect(PROPOSAL_KINDS.filter((kind) => occasions.includes(kind))).toEqual([]);
  });
});

describe('OCCASION_KINDS', () => {
  it('lleva los momentos en que cabe decir algo, no los apuntes que se sacan en ellos', () => {
    expect(OCCASION_KINDS).toEqual(['greeting', 'return', 'silence']);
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
    { kind: 'date', sense: 'clock' },
    { kind: 'opinion', sense: 'memory' },
    { kind: 'break', sense: 'clock' },
  ])('rechaza %j', (value) => {
    expect(isTurnTrigger(value)).toBe(false);
  });
});

describe('isReminderEntry', () => {
  const reminder = { origin: 'shiro', trigger: { kind: 'reminder', sense: 'clock' } };

  it('reconoce la respuesta de un turno de recordatorios', () => {
    expect(isReminderEntry({ role: 'assistant', metadata: reminder })).toBe(true);
  });

  it.each([
    ['otro disparo', { origin: 'shiro', trigger: { kind: 'greeting', sense: 'app' } }],
    ['sin disparo (lo que vuelve de Letta)', { origin: 'shiro' }],
    ['un disparo mal formado', { origin: 'shiro', trigger: { kind: 'reminder' } }],
    ['otro origen', { ...reminder, origin: 'user' }],
  ])('no marca una respuesta con %s', (_case, metadata) => {
    expect(isReminderEntry({ role: 'assistant', metadata })).toBe(false);
  });

  it('no marca una entrada que no es de Shiro', () => {
    expect(isReminderEntry({ role: 'user', metadata: reminder })).toBe(false);
    expect(isReminderEntry({ role: 'assistant' })).toBe(false);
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
