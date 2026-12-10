import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap, type SenseFacts } from '@proyecto-shiro/core';
import type { SenseReading } from '../../../src/senses/sense-hub.js';
import { wireSenses } from '../../../src/senses/wire-senses.js';

const facts: SenseFacts = { active: true, idle_minutes: 0, program: 'other', kind: 'other' };
const computer: SenseReading = {
  id: 'computer',
  source: 'local',
  scope: 'private',
  inContext: true,
  status: 'ok',
  facts,
};
const mail: SenseReading = {
  id: 'mail',
  source: 'network',
  scope: 'private',
  inContext: true,
  status: 'ok',
  facts: { unread: 3 },
};

function fakeHub(readings: SenseReading[]) {
  const listeners = new Set<(reading: SenseReading) => void>();
  return {
    all: () => readings,
    onChange(listener: (reading: SenseReading) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    change(reading: SenseReading) {
      for (const listener of listeners) listener(reading);
    },
    listenerCount: () => listeners.size,
  };
}

describe('wireSenses', () => {
  let bus: EventBus<EventMap>;
  let logger: Logger;
  let seen: EventMap['sense:changed'][];
  let hidden: boolean;

  beforeEach(() => {
    logger = new Logger('error');
    bus = new EventBus<EventMap>({ logger });
    seen = [];
    hidden = false;
    bus.on('sense:changed', (event) => {
      seen.push(event);
    });
  });

  function wire(readings: SenseReading[]) {
    const hub = fakeHub(readings);
    const senses = wireSenses({ bus, hub, hidden: () => hidden, userId: 'me', logger });
    return { hub, senses };
  }

  it('al anunciar cuenta cada sentido encendido, con los datos de los locales', async () => {
    const { senses } = wire([computer, mail]);
    await senses.announce();
    expect(seen).toStrictEqual([
      { id: 'computer', status: 'ok', facts, userId: 'me' },
      // Lo de una cuenta de fuera no viaja hasta que el bus tenga token.
      { id: 'mail', status: 'ok', userId: 'me' },
    ]);
  });

  it('sin sentidos encendidos no anuncia nada', async () => {
    const { senses } = wire([]);
    await senses.announce();
    expect(seen).toStrictEqual([]);
  });

  it('cuenta cada cambio del hub', async () => {
    const { hub } = wire([computer]);
    hub.change({ ...computer, status: 'failing', facts: undefined });
    await vi.waitFor(() => {
      expect(seen).toStrictEqual([{ id: 'computer', status: 'failing', userId: 'me' }]);
    });
  });

  it('con un modo público puesto ningún evento lleva datos', async () => {
    const { hub, senses } = wire([computer]);
    hidden = true;
    await senses.announce();
    hub.change(computer);
    await vi.waitFor(() => {
      expect(seen).toHaveLength(2);
    });
    expect(seen).toStrictEqual([
      { id: 'computer', status: 'ok', userId: 'me' },
      { id: 'computer', status: 'ok', userId: 'me' },
    ]);
  });

  it('sin la opción hidden, los datos locales viajan', async () => {
    const hub = fakeHub([computer]);
    const senses = wireSenses({ bus, hub, userId: 'me', logger });
    await senses.announce();
    expect(seen).toStrictEqual([{ id: 'computer', status: 'ok', facts, userId: 'me' }]);
  });

  it('si el bus falla, anunciar no lanza', async () => {
    const { senses } = wire([computer]);
    vi.spyOn(bus, 'emit').mockRejectedValue(new Error('sin bus'));
    await expect(senses.announce()).resolves.toBeUndefined();
  });

  it('el servidor no escucha el evento: uno falso no cambia nada', async () => {
    const { hub, senses } = wire([computer]);
    await bus.emit('sense:changed', { id: 'computer', status: 'failing', userId: 'otro' });
    seen.length = 0;
    await senses.announce();
    expect(hub.all()).toStrictEqual([computer]);
    expect(seen).toStrictEqual([{ id: 'computer', status: 'ok', facts, userId: 'me' }]);
  });

  it('al soltarlo deja de escuchar al hub', () => {
    const { hub, senses } = wire([computer]);
    expect(hub.listenerCount()).toBe(1);
    senses.dispose();
    expect(hub.listenerCount()).toBe(0);
  });
});
