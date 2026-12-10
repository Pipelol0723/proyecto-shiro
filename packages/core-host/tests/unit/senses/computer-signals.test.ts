import { describe, expect, it } from 'vitest';
import type { SenseFacts } from '@proyecto-shiro/core';
import { computerSignals } from '../../../src/senses/computer-signals.js';
import type { SenseReading } from '../../../src/senses/sense-hub.js';

const facts: SenseFacts = {
  active: true,
  idle_minutes: 0,
  program: 'Visual Studio Code',
  kind: 'work',
};

function reading(overrides: Partial<SenseReading> = {}): SenseReading {
  return {
    id: 'computer',
    source: 'local',
    scope: 'private',
    inContext: true,
    status: 'ok',
    facts,
    ...overrides,
  };
}

function signalsFor(current: SenseReading | undefined) {
  return computerSignals({ get: (id) => (id === 'computer' ? current : undefined) });
}

const idle = (kind: string): SenseReading =>
  reading({ facts: { ...facts, active: false, idle_minutes: 12, kind } });

describe('computerSignals', () => {
  it('con el sentido apagado no dice nada', () => {
    const signals = signalsFor(undefined);
    expect(signals.away()).toBe(false);
    expect(signals.inCall()).toBe(false);
  });

  it.each(['unknown', 'failing'] as const)('en %s no dice nada', (status) => {
    const { facts: _facts, ...silent } = reading({ status });
    const signals = signalsFor(silent);
    expect(signals.away()).toBe(false);
    expect(signals.inCall()).toBe(false);
  });

  it('no usa los datos de una lectura que no está en ok', () => {
    // El objeto de estado no guarda datos con un fallo; si los guardara, no valdrían.
    const stale = { ...idle('call'), status: 'failing' as const };
    const signals = signalsFor(stale);
    expect(signals.away()).toBe(false);
    expect(signals.inCall()).toBe(false);
  });

  it('mientras el dueño toca el equipo no lo da por ausente', () => {
    expect(signalsFor(reading()).away()).toBe(false);
  });

  it.each(['work', 'other', 'none'])(
    'tras un rato sin tocarlo con «%s» delante lo da por ausente',
    (kind) => {
      expect(signalsFor(idle(kind)).away()).toBe(true);
    },
  );

  it.each(['call', 'video', 'game'])(
    'con «%s» delante, no tocar el equipo no es haberse ido',
    (kind) => {
      expect(signalsFor(idle(kind)).away()).toBe(false);
    },
  );

  it('dice que está en una llamada, la esté tocando o no', () => {
    expect(signalsFor(reading({ facts: { ...facts, kind: 'call' } })).inCall()).toBe(true);
    expect(signalsFor(idle('call')).inCall()).toBe(true);
    expect(signalsFor(idle('video')).inCall()).toBe(false);
  });

  it('vale también con in_context apagado: ese ajuste no quita las reglas', () => {
    const signals = signalsFor({ ...idle('work'), inContext: false });
    expect(signals.away()).toBe(true);
    expect(signalsFor({ ...idle('call'), inContext: false }).inCall()).toBe(true);
  });

  it('pregunta cada vez: no se queda con una lectura vieja', () => {
    let current: SenseReading | undefined = idle('work');
    const signals = computerSignals({ get: () => current });
    expect(signals.away()).toBe(true);
    current = reading();
    expect(signals.away()).toBe(false);
    current = undefined;
    expect(signals.away()).toBe(false);
  });

  it('un dato que no es del tipo esperado no cuenta', () => {
    const odd = reading({ facts: { ...facts, active: 'no', kind: 7 } as unknown as SenseFacts });
    const signals = signalsFor(odd);
    expect(signals.away()).toBe(false);
    expect(signals.inCall()).toBe(false);
  });

  it('solo mira el sentido del equipo', () => {
    const signals = computerSignals({
      get: (id) => (id === 'computer' ? undefined : { ...idle('call'), id }),
    });
    expect(signals.away()).toBe(false);
    expect(signals.inCall()).toBe(false);
  });
});
