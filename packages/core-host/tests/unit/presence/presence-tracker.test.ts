import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import {
  createPresenceTracker,
  type PresenceTracker,
} from '../../../src/presence/presence-tracker.js';

const absent = { connected: false, inFront: false, muted: false, composing: false };
const unreported = { ...absent, connected: true };
const active = { ...unreported, inFront: true, muted: true, composing: true };
const report = { visible: true, muted: true, composing: true, userId: 'me' };

describe('createPresenceTracker', () => {
  let clientCount: number;
  let time: number;
  let bus: EventBus<EventMap>;
  let logger: Logger;
  let tracker: PresenceTracker;

  beforeEach(() => {
    clientCount = 1;
    time = 0;
    logger = new Logger('error');
    bus = new EventBus<EventMap>({ logger });
    tracker = createPresenceTracker({
      bus,
      logger,
      clientCount: () => clientCount,
      now: () => time,
    });
  });

  it('sin clientes ningún indicador es verdadero', () => {
    clientCount = 0;
    expect(tracker.get()).toEqual(absent);
  });

  it('un cliente que aún no informa solo cuenta como conectado', () => {
    tracker.clientConnected();
    expect(tracker.get()).toEqual(unreported);
  });

  it('la visibilidad y el silencio siguen el último informe', async () => {
    await bus.emit('presence:reported', { ...report, composing: false });
    expect(tracker.get()).toEqual({ ...active, composing: false });

    await bus.emit('presence:reported', {
      ...report,
      visible: false,
      muted: false,
      composing: false,
    });
    expect(tracker.get()).toEqual(unreported);
  });

  it('composing caduca a los dos minutos desde que pasa a verdadero', async () => {
    await bus.emit('presence:reported', report);
    expect(tracker.get().composing).toBe(true);

    time = 60_000;
    await bus.emit('presence:reported', report);
    time = 119_000;
    expect(tracker.get().composing).toBe(true);
    const debug = vi.spyOn(logger, 'debug');
    time = 120_000;
    expect(tracker.get().composing).toBe(false);

    await bus.emit('presence:reported', report);
    expect(tracker.get().composing).toBe(false);
    expect(debug).toHaveBeenCalledTimes(1);
    await bus.emit('presence:reported', { ...report, composing: false });
    await bus.emit('presence:reported', report);
    expect(tracker.get().composing).toBe(true);
  });

  it('una nueva conexión borra el informe anterior', async () => {
    await bus.emit('presence:reported', report);
    clientCount = 2;
    tracker.clientConnected();
    expect(tracker.get()).toEqual(unreported);
  });

  it('al desconectarse el último cliente se apagan todos los indicadores', async () => {
    await bus.emit('presence:reported', report);
    expect(tracker.get()).toEqual(active);
    clientCount = 0;
    expect(tracker.get()).toEqual(absent);
  });

  it.each(['visible', 'muted', 'composing'] as const)(
    'descarta un informe con %s inválido',
    async (field) => {
      const warn = vi.spyOn(logger, 'warn');
      await bus.emit('presence:reported', report);
      const malformed: unknown = {
        ...report,
        visible: false,
        muted: false,
        composing: false,
        [field]: 'false',
      };
      await bus.emit('presence:reported', malformed as EventMap['presence:reported']);
      expect(tracker.get()).toEqual(active);
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  it('dispose deja de escuchar informes', async () => {
    tracker.dispose();
    await bus.emit('presence:reported', report);
    expect(tracker.get()).toEqual(unreported);
  });
});
