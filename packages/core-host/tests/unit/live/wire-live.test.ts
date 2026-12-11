import { EventBus, Logger, type EventMap, type IPublicChannel } from '@proyecto-shiro/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wireLive, type LiveWiring, type WireLiveOptions } from '../../../src/live/wire-live.js';
import { createFakeChannel, type FakeChannel } from '../../helpers/fake-channel.js';

type Report = EventMap['live:changed'];

let bus: EventBus<EventMap>;
let seen: Report[];
let isPublic: boolean;
let channel: FakeChannel | undefined;
let wirings: LiveWiring[];

beforeEach(() => {
  bus = new EventBus<EventMap>({ logger: new Logger('error') });
  seen = [];
  isPublic = false;
  channel = undefined;
  wirings = [];
  bus.on('live:changed', (report) => {
    seen.push(report);
  });
});

afterEach(async () => {
  await Promise.all(wirings.map((wiring) => wiring.dispose()));
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function wire(options: Partial<WireLiveOptions> = {}): LiveWiring {
  const wiring = wireLive({
    bus,
    enabled: true,
    createChannel: (onChange) => {
      channel = createFakeChannel({ id: 'twitch', onChange });
      return channel;
    },
    publicMode: () => isPublic,
    userId: 'me',
    logger: new Logger('error'),
    ...options,
  });
  wirings.push(wiring);
  return wiring;
}

const idle = { id: 'twitch', state: 'idle', messagesPerMinute: 0 };
const connected = (messagesPerMinute = 0) => ({
  id: 'twitch',
  state: 'connected',
  messagesPerMinute,
});

describe('wireLive', () => {
  it('con la faceta apagada no crea el canal y lo dice', async () => {
    const createChannel = vi.fn<(onChange: () => void) => IPublicChannel>();
    const live = wire({ enabled: false, createChannel });
    isPublic = true;
    live.sync();
    await live.announce();
    expect(createChannel).not.toHaveBeenCalled();
    expect(seen).toStrictEqual([{ enabled: false, userId: 'me' }]);
  });

  it('sin canal encendido dice solo que la faceta está encendida', async () => {
    const live = wire({ createChannel: undefined });
    isPublic = true;
    live.sync();
    await live.announce();
    expect(seen).toStrictEqual([{ enabled: true, userId: 'me' }]);
  });

  it('sin un modo público no arranca el canal', async () => {
    const live = wire();
    live.sync();
    await live.announce();
    expect(channel?.starts).toBe(0);
    expect(seen).toStrictEqual([{ enabled: true, channel: idle, userId: 'me' }]);
  });

  it('con un modo público lo arranca, y al quitarlo lo para', async () => {
    const live = wire();
    isPublic = true;
    live.sync();
    live.sync();
    await vi.waitFor(() => {
      expect(seen.at(-1)?.channel).toStrictEqual(connected());
    });
    expect(channel?.starts).toBe(1);

    isPublic = false;
    live.sync();
    await vi.waitFor(() => {
      expect(seen.at(-1)?.channel).toStrictEqual(idle);
    });
    expect(channel?.stops).toBe(1);

    isPublic = true;
    live.sync();
    await vi.waitFor(() => {
      expect(seen.at(-1)?.channel).toStrictEqual(connected());
    });
    expect(channel?.starts).toBe(2);
  });

  it('cuenta cada cambio una vez, y al conectar un cliente lo repite', async () => {
    const live = wire();
    isPublic = true;
    live.sync();
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    channel?.set('connected', 0);
    channel?.set('failing');
    channel?.set('connected', 4);
    await vi.waitFor(() => {
      expect(seen.map((report) => report.channel)).toStrictEqual([
        connected(),
        { id: 'twitch', state: 'failing', messagesPerMinute: 0 },
        connected(4),
      ]);
    });
    await live.announce();
    expect(seen.at(-1)).toStrictEqual({ enabled: true, channel: connected(4), userId: 'me' });
    expect(seen).toHaveLength(4);
  });

  it('mira el recuento cada poco, porque el canal no avisa de él', async () => {
    vi.useFakeTimers();
    let messages = 0;
    const quiet: IPublicChannel = {
      id: 'twitch',
      start: () => Promise.resolve(),
      status: () => ({ state: 'connected', messagesPerMinute: messages }),
      stop: () => Promise.resolve(),
    };
    const live = wire({ createChannel: () => quiet, pollMs: 1_000 });
    isPublic = true;
    live.sync();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.map((report) => report.channel?.messagesPerMinute)).toStrictEqual([0]);

    messages = 9;
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.map((report) => report.channel?.messagesPerMinute)).toStrictEqual([0, 9]);

    // Parado ya no mira: lo que cambie después no se cuenta.
    isPublic = false;
    live.sync();
    await vi.advanceTimersByTimeAsync(0);
    messages = 20;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seen.map((report) => report.channel?.messagesPerMinute)).toStrictEqual([0, 9]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('si el canal no arranca, lo deja parado y lo vuelve a intentar con el siguiente cambio', async () => {
    // El registro se mira donde se escribe: `wireLive` usa un Logger hijo.
    const written = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const logger = new Logger('debug');
    let fails = true;
    const fake = createFakeChannel({ id: 'twitch' });
    const flaky: IPublicChannel = {
      id: fake.id,
      start: (signal) =>
        fails ? Promise.reject(new Error('TEXTO-QUE-NO-DEBE-SALIR')) : fake.start(signal),
      status: () => fake.status(),
      stop: () => fake.stop(),
    };
    const live = wire({ createChannel: () => flaky, logger });
    isPublic = true;
    live.sync();
    await vi.waitFor(() => {
      expect(fake.stops).toBe(1);
    });
    const lines = JSON.stringify(written.map((spy) => spy.mock.calls));
    expect(lines).toContain('no se pudo arrancar el canal del directo');
    expect(lines).not.toContain('TEXTO-QUE-NO-DEBE-SALIR');

    fails = false;
    live.sync();
    await vi.waitFor(() => {
      expect(seen.at(-1)?.channel).toStrictEqual(connected());
    });
  });

  it('un canal que lanza al arrancar, en vez de rechazar, tampoco rompe nada', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let throws = true;
    const fake = createFakeChannel({ id: 'twitch' });
    const rude: IPublicChannel = {
      id: fake.id,
      start: (signal) => {
        if (throws) throw new Error('sin arranque');
        return fake.start(signal);
      },
      status: () => fake.status(),
      stop: () => fake.stop(),
    };
    const live = wire({ createChannel: () => rude });
    isPublic = true;
    expect(() => {
      live.sync();
    }).not.toThrow();
    await vi.waitFor(() => {
      expect(fake.stops).toBe(1);
    });

    throws = false;
    live.sync();
    await vi.waitFor(() => {
      expect(seen.at(-1)?.channel).toStrictEqual(connected());
    });
  });

  it('poner y quitar el modo seguido no deja dos arranques a la vez', async () => {
    const live = wire();
    isPublic = true;
    live.sync();
    isPublic = false;
    live.sync();
    isPublic = true;
    live.sync();
    await vi.waitFor(() => {
      expect(seen.at(-1)?.channel).toStrictEqual(connected());
    });
    expect(channel?.starts).toBe(2);
    expect(channel?.stops).toBe(1);
  });

  it('un canal que lanza al preguntarle no rompe nada', async () => {
    const broken: IPublicChannel = {
      id: 'twitch',
      start: () => Promise.resolve(),
      status: () => {
        throw new Error('sin estado');
      },
      stop: () => Promise.reject(new Error('sin parada')),
    };
    const live = wire({ createChannel: () => broken });
    isPublic = true;
    live.sync();
    await expect(live.announce()).resolves.toBeUndefined();
    await expect(live.dispose()).resolves.toBeUndefined();
    expect(seen).toStrictEqual([]);
  });

  it('al cerrar para el canal y ya no cuenta nada más', async () => {
    const live = wire();
    isPublic = true;
    live.sync();
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    await live.dispose();
    expect(channel?.stops).toBe(1);
    channel?.set('connected', 3);
    live.sync();
    await live.announce();
    expect(seen).toHaveLength(1);
    expect(channel?.starts).toBe(1);
  });
});
