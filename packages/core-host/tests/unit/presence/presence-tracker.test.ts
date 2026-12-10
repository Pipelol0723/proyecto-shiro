import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import {
  createPresenceTracker,
  OWNER_SPOKE_GRACE_MS,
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

describe('createPresenceTracker con el sentido del equipo', () => {
  let clientCount: number;
  let time: number;
  let away: boolean;
  let bus: EventBus<EventMap>;
  let logger: Logger;
  let tracker: PresenceTracker;
  const visible = { ...report, muted: false, composing: false };
  const inFront = { connected: true, inFront: true, muted: false, composing: false };
  const accept = (origin: EventMap['turn:accepted']['origin']) =>
    bus.emit('turn:accepted', { origin, turnId: 't1', userId: 'me' });

  beforeEach(async () => {
    clientCount = 1;
    time = 10 * OWNER_SPOKE_GRACE_MS;
    away = false;
    logger = new Logger('error');
    bus = new EventBus<EventMap>({ logger });
    tracker = createPresenceTracker({
      bus,
      logger,
      clientCount: () => clientCount,
      away: () => away,
      now: () => time,
    });
    await bus.emit('presence:reported', visible);
  });

  it('mientras el equipo no lo da por ausente, manda la ventana', () => {
    expect(tracker.get()).toEqual(inFront);
  });

  it('si el equipo lo da por ausente, deja de estar delante aunque la ventana se vea', () => {
    away = true;
    expect(tracker.get()).toEqual({ ...inFront, inFront: false });
    away = false;
    expect(tracker.get()).toEqual(inFront);
  });

  it('solo quita: con la ventana oculta, tocar el equipo no lo pone delante', async () => {
    await bus.emit('presence:reported', { ...visible, visible: false });
    expect(tracker.get().inFront).toBe(false);
  });

  it('con la ventana oculta no está delante ni con un mensaje reciente', async () => {
    await accept('user');
    await bus.emit('presence:reported', { ...visible, visible: false });
    away = true;
    expect(tracker.get().inFront).toBe(false);
    time += OWNER_SPOKE_GRACE_MS;
    expect(tracker.get().inFront).toBe(false);
  });

  it('si la señal del equipo falla, vale como si no la hubiera y la presencia no se rompe', async () => {
    const failure = new Error('sin lectura');
    const failing = createPresenceTracker({
      bus,
      logger,
      clientCount: () => clientCount,
      away: () => {
        throw failure;
      },
      now: () => time,
    });
    await bus.emit('presence:reported', visible);
    const debug = vi.spyOn(logger, 'debug');
    expect(failing.get()).toEqual(inFront);
    expect(debug).toHaveBeenCalledWith('falló la señal del equipo', { err: failure });
    failing.dispose();
  });

  it('no toca el silencio ni el mensaje a medias', async () => {
    await bus.emit('presence:reported', report);
    away = true;
    expect(tracker.get()).toEqual({
      connected: true,
      inFront: false,
      muted: true,
      composing: true,
    });
  });

  it('un mensaje del dueño cuenta como actividad durante cinco minutos', async () => {
    away = true;
    await accept('user');
    expect(tracker.get().inFront).toBe(true);
    time += OWNER_SPOKE_GRACE_MS - 1;
    expect(tracker.get().inFront).toBe(true);
    time += 1;
    expect(tracker.get().inFront).toBe(false);
    await accept('user');
    expect(tracker.get().inFront).toBe(true);
  });

  it.each(['shiro', 'system'] as const)('un turno de origen %s no cuenta', async (origin) => {
    away = true;
    await accept(origin);
    expect(tracker.get().inFront).toBe(false);
  });

  it('un aviso de turno sin forma no cuenta', async () => {
    away = true;
    await bus.emit('turn:accepted', undefined as unknown as EventMap['turn:accepted']);
    await bus.emit('turn:accepted', {} as EventMap['turn:accepted']);
    expect(tracker.get().inFront).toBe(false);
  });

  it('el mensaje del dueño no lo pone delante con la ventana oculta ni sin clientes', async () => {
    await accept('user');
    await bus.emit('presence:reported', { ...visible, visible: false });
    expect(tracker.get().inFront).toBe(false);
    await bus.emit('presence:reported', visible);
    clientCount = 0;
    expect(tracker.get().inFront).toBe(false);
  });

  it('con el reloj atrasado no da al dueño por ausente', async () => {
    away = true;
    await accept('user');
    time -= 3 * OWNER_SPOKE_GRACE_MS;
    expect(tracker.get().inFront).toBe(true);
  });

  it('anota el cambio en depuración cuando el equipo lo da por ausente', () => {
    tracker.get();
    const debug = vi.spyOn(logger, 'debug');
    away = true;
    tracker.get();
    tracker.get();
    expect(debug).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledWith('cambió la presencia', { ...inFront, inFront: false });
  });

  it('dispose deja de escuchar también los turnos', async () => {
    away = true;
    tracker.dispose();
    await accept('user');
    expect(tracker.get().inFront).toBe(false);
  });
});
