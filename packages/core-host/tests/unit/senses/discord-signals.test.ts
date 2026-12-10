import { describe, expect, it } from 'vitest';
import type { SenseFacts } from '@proyecto-shiro/core';
import { discordSignals } from '../../../src/senses/discord-signals.js';
import type { SenseReading } from '../../../src/senses/sense-hub.js';

function reading(overrides: Partial<SenseReading> = {}): SenseReading {
  return {
    id: 'discord',
    source: 'local',
    scope: 'private',
    inContext: true,
    status: 'ok',
    facts: { in_call: true },
    ...overrides,
  };
}

function signalsFor(current: SenseReading | undefined) {
  return discordSignals({ get: (id) => (id === 'discord' ? current : undefined) });
}

describe('discordSignals', () => {
  it('en una llamada lo dice', () => {
    expect(signalsFor(reading()).inCall()).toBe(true);
  });

  it('fuera de una llamada, no', () => {
    expect(signalsFor(reading({ facts: { in_call: false } })).inCall()).toBe(false);
  });

  it('con el sentido apagado no dice nada', () => {
    expect(signalsFor(undefined).inCall()).toBe(false);
  });

  it.each(['unknown', 'failing'] as const)('en %s no dice nada, aunque queden datos', (status) => {
    expect(signalsFor(reading({ status })).inCall()).toBe(false);
    const { facts: _facts, ...silent } = reading({ status });
    expect(signalsFor(silent).inCall()).toBe(false);
  });

  it.each<SenseFacts>([{}, { in_call: 'true' }, { in_call: 1 }])(
    'con los datos %j no dice nada',
    (facts) => {
      expect(signalsFor(reading({ facts })).inCall()).toBe(false);
    },
  );

  it('vale también con in_context apagado: ese ajuste es de los modelos', () => {
    expect(signalsFor(reading({ inContext: false })).inCall()).toBe(true);
  });

  it('pregunta cada vez y solo por su sentido', () => {
    let current: SenseReading | undefined = reading({ facts: { in_call: false } });
    const asked: string[] = [];
    const signals = discordSignals({
      get: (id) => {
        asked.push(id);
        return current;
      },
    });
    expect(signals.inCall()).toBe(false);
    current = reading();
    expect(signals.inCall()).toBe(true);
    expect(asked).toStrictEqual(['discord', 'discord']);
  });
});
