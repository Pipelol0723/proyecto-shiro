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

const obs: SenseReading = {
  id: 'obs',
  source: 'local',
  scope: 'public',
  inContext: true,
  status: 'ok',
  facts: { streaming: true, scene: 'la escena del juego' },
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

  it('un sentido que no está en ok no lleva datos aunque los traiga', async () => {
    const { hub, senses } = wire([{ ...computer, status: 'failing' }]);
    await senses.announce();
    hub.change({ ...computer, status: 'unknown' });
    await vi.waitFor(() => {
      expect(seen).toHaveLength(2);
    });
    expect(seen).toStrictEqual([
      { id: 'computer', status: 'failing', userId: 'me' },
      { id: 'computer', status: 'unknown', userId: 'me' },
    ]);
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

  it('un sentido público lleva sus datos también con un modo público puesto', async () => {
    const { senses } = wire([computer, obs]);
    hidden = true;
    await senses.announce();
    expect(seen).toStrictEqual([
      { id: 'computer', status: 'ok', userId: 'me' },
      { id: 'obs', status: 'ok', facts: obs.facts, userId: 'me' },
    ]);
  });

  it('un sentido público que no contesta, o de una cuenta de fuera, va sin datos', async () => {
    const { senses } = wire([
      { ...obs, status: 'failing' },
      { ...obs, id: 'chat', source: 'network' },
    ]);
    await senses.announce();
    expect(seen).toStrictEqual([
      { id: 'obs', status: 'failing', userId: 'me' },
      { id: 'chat', status: 'ok', userId: 'me' },
    ]);
  });

  it('mira si hay un modo público cada vez que anuncia', async () => {
    const { senses } = wire([computer]);
    await senses.announce();
    hidden = true;
    await senses.announce();
    hidden = false;
    await senses.announce();
    expect(seen).toStrictEqual([
      { id: 'computer', status: 'ok', facts, userId: 'me' },
      { id: 'computer', status: 'ok', userId: 'me' },
      { id: 'computer', status: 'ok', facts, userId: 'me' },
    ]);
  });

  it('si no se puede saber si hay un modo público, no sale nada', async () => {
    const hub = fakeHub([computer]);
    const senses = wireSenses({
      bus,
      hub,
      hidden: () => {
        throw new Error('sin modo de actividad');
      },
      userId: 'me',
      logger,
    });
    await expect(senses.announce()).resolves.toBeUndefined();
    expect(seen).toStrictEqual([]);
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
    const on = vi.spyOn(bus, 'on');
    const { hub, senses } = wire([computer]);
    expect(on).not.toHaveBeenCalled();
    await bus.emit('sense:changed', { id: 'computer', status: 'failing', userId: 'otro' });
    seen.length = 0;
    await senses.announce();
    expect(hub.all()).toStrictEqual([computer]);
    expect(seen).toStrictEqual([{ id: 'computer', status: 'ok', facts, userId: 'me' }]);
  });

  it('al soltarlo deja de escuchar al hub y no cuenta más cambios', async () => {
    const { hub, senses } = wire([computer]);
    expect(hub.listenerCount()).toBe(1);
    senses.dispose();
    expect(hub.listenerCount()).toBe(0);
    hub.change(computer);
    await Promise.resolve();
    expect(seen).toStrictEqual([]);
  });
});
