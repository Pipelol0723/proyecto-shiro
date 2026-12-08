/**
 * Tests de la petición de borrar la memoria por el bus (P-11b): dos pasos,
 * primero el recuento y después la confirmación con la ficha del recuento.
 */

import { describe, expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import { deferred } from '../../helpers/pipeline-fakes.js';
import {
  memoryClearSince,
  wireMemoryClear,
  type MemoryClearOptions,
} from '../../../src/memory/clear-requests.js';

const USER = 'default';
/** Las 15:30 del 28 de noviembre, hora local del equipo que ejecuta el test. */
const START = new Date(2026, 10, 28, 15, 30, 0);
const MIDNIGHT = new Date(2026, 10, 28).toISOString();

function setup(
  options: {
    count?: number;
    clearLocal?: () => { deleted: number; applied: Promise<void> };
    reminders?: MemoryClearOptions['reminders'];
    beforeClear?: MemoryClearOptions['beforeClear'];
    extra?: Pick<MemoryClearOptions, 'publicMemory' | 'publicMode'>;
  } = {},
) {
  const logger = new Logger('error', { module: 'test' });
  const bus = new EventBus<EventMap>({ logger });
  const memory = {
    countSince: vi.fn((_since?: string) => options.count ?? 3),
    clearLocal: vi.fn(
      options.clearLocal ??
        ((_options?: { since?: string }) => ({
          deleted: options.count ?? 3,
          applied: Promise.resolve(),
        })),
    ),
    clearPending: vi.fn(() => false),
  };
  let now = START;
  let tokens = 0;
  const previewed: EventMap['memory:clear-previewed'][] = [];
  const cleared: EventMap['memory:cleared'][] = [];
  const rejected: EventMap['memory:clear-rejected'][] = [];
  bus.on('memory:clear-previewed', (p) => {
    previewed.push(p);
  });
  bus.on('memory:cleared', (p) => {
    cleared.push(p);
  });
  bus.on('memory:clear-rejected', (p) => {
    rejected.push(p);
  });
  const dispose = wireMemoryClear({
    bus,
    memory,
    ...(options.reminders !== undefined ? { reminders: options.reminders } : {}),
    ...(options.beforeClear !== undefined ? { beforeClear: options.beforeClear } : {}),
    ...options.extra,
    logger,
    userId: USER,
    now: () => now,
    newToken: () => {
      tokens += 1;
      return 'ficha-' + String(tokens);
    },
    ttlMs: 60_000,
  });
  return {
    bus,
    memory,
    previewed,
    cleared,
    rejected,
    dispose,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('memoryClearSince', () => {
  it('«hoy» empieza a medianoche, hora local', () => {
    expect(memoryClearSince('today', START)).toBe(MIDNIGHT);
  });

  it('«la última semana» son los siete días anteriores a ahora', () => {
    expect(memoryClearSince('week', START)).toBe(
      new Date(START.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString(),
    );
  });

  it('«todo» no tiene principio', () => {
    expect(memoryClearSince('all', START)).toBeUndefined();
  });
});

describe('wireMemoryClear', () => {
  it('espera el corte del repaso después de validar la ficha y antes de borrar', async () => {
    const stopped = deferred();
    const started = deferred();
    const beforeClear = vi.fn(() => {
      started.resolve();
      return stopped.promise;
    });
    const clear = vi.fn(() => 2);
    const t = setup({ beforeClear, reminders: { clear } });
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    await t.bus.emit('memory:clear', { token: 'otra-ficha', userId: 'me' });
    expect(beforeClear).not.toHaveBeenCalled();

    const clearing = t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });
    await started.promise;
    expect(clear).not.toHaveBeenCalled();
    expect(t.memory.clearLocal).not.toHaveBeenCalled();
    stopped.resolve();
    await clearing;
    expect(clear).toHaveBeenCalledOnce();
    expect(t.memory.clearLocal).toHaveBeenCalledOnce();
    expect(t.cleared).toHaveLength(1);
  });

  it('borra la memoria y los recordatorios aunque falle el corte del repaso', async () => {
    const beforeClear = vi.fn().mockRejectedValue(new Error('no se pudo cortar'));
    const clear = vi.fn(() => 2);
    const t = setup({ beforeClear, reminders: { clear } });
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(beforeClear).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledOnce();
    expect(t.memory.clearLocal).toHaveBeenCalledOnce();
    expect(t.cleared).toHaveLength(1);
  });

  it.each(['all', 'today', 'week'] as const)(
    'borra los recordatorios antes de la memoria con alcance %s',
    async (scope) => {
      const clear = vi.fn(() => 2);
      const t = setup({ reminders: { clear } });
      await t.bus.emit('memory:clear-preview', { scope, userId: 'me' });
      const since = t.previewed[0]?.since;
      expect(since).toBe(memoryClearSince(scope, START));
      expect(clear).not.toHaveBeenCalled();
      t.advance(1000);

      await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

      expect(clear.mock.calls).toEqual([[since === undefined ? undefined : Date.parse(since)]]);
      expect(clear.mock.invocationCallOrder[0]).toBeLessThan(
        t.memory.clearLocal.mock.invocationCallOrder[0] ?? 0,
      );
      expect(t.cleared).toHaveLength(1);
    },
  );

  it('si falla el borrado de recordatorios, conserva la memoria y rechaza la petición', async () => {
    const t = setup({
      reminders: {
        clear: () => {
          throw new Error('disco lleno');
        },
      },
    });
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.memory.clearLocal).not.toHaveBeenCalled();
    expect(t.cleared).toEqual([]);
    expect(t.rejected).toEqual([{ reason: 'failed', userId: USER }]);
  });

  it('el recuento no borra nada: dice cuántos turnos serían y da una ficha', async () => {
    const t = setup({ count: 24 });

    await t.bus.emit('memory:clear-preview', { scope: 'today', userId: 'me' });

    expect(t.memory.clearLocal).not.toHaveBeenCalled();
    expect(t.memory.countSince).toHaveBeenCalledWith(MIDNIGHT);
    expect(t.previewed).toEqual([
      {
        scope: 'today',
        count: 24,
        since: MIDNIGHT,
        token: 'ficha-1',
        expiresAt: new Date(START.getTime() + 60_000).toISOString(),
        userId: USER,
      },
    ]);
  });

  it('con la ficha del recuento, borra ese periodo y lo anuncia', async () => {
    const t = setup({ count: 24 });
    await t.bus.emit('memory:clear-preview', { scope: 'today', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.memory.clearLocal).toHaveBeenCalledTimes(1);
    expect(t.memory.clearLocal).toHaveBeenCalledWith({ since: MIDNIGHT });
    expect(t.cleared).toEqual([
      { scope: 'today', deleted: 24, since: MIDNIGHT, lettaPending: false, userId: USER },
    ]);
    expect(t.rejected).toEqual([]);
  });

  it('«todo» borra sin principio', async () => {
    const t = setup({ count: 100 });
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    expect(t.previewed[0]).not.toHaveProperty('since');

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.memory.clearLocal).toHaveBeenCalledWith({});
    expect(t.cleared[0]).toEqual({ scope: 'all', deleted: 100, lettaPending: false, userId: USER });
  });

  it('borra lo que se enseñó en el recuento, aunque mientras tanto cambie el día', async () => {
    const t = setup();
    await t.bus.emit('memory:clear-preview', { scope: 'today', userId: 'me' });
    t.advance(30_000);

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.memory.clearLocal).toHaveBeenCalledWith({ since: MIDNIGHT });
  });

  it('sin recuento previo no se borra nada', async () => {
    const t = setup();

    await t.bus.emit('memory:clear', { token: 'inventada', userId: 'me' });

    expect(t.memory.clearLocal).not.toHaveBeenCalled();
    expect(t.rejected).toEqual([{ reason: 'unknown-token', userId: USER }]);
  });

  it.each([undefined, null, 7, {}, ''])(
    'una ficha que no es un texto (%j) no borra nada ni rompe, con recuento o sin él',
    async (token) => {
      const hostile = { token: token as string, userId: 'me' };
      const t = setup();

      // Sin recuento: no hay ficha con la que comparar.
      await t.bus.emit('memory:clear', hostile);
      // Con un recuento pendiente tampoco.
      await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
      await t.bus.emit('memory:clear', hostile);

      expect(t.memory.clearLocal).not.toHaveBeenCalled();
      expect(t.rejected).toEqual([
        { reason: 'unknown-token', userId: USER },
        { reason: 'unknown-token', userId: USER },
      ]);
      // El recuento sigue valiendo: un mensaje basura no lo gasta.
      await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });
      expect(t.memory.clearLocal).toHaveBeenCalledTimes(1);
    },
  );

  it.each([null, undefined, 'texto', 7])(
    'un mensaje que no es ni un objeto (%j) no borra nada ni rompe',
    async (payload) => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const junk = payload as unknown as { scope: 'all'; token: string; userId: string };
      const t = setup();
      await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

      await t.bus.emit('memory:clear', junk);
      await t.bus.emit('memory:clear-preview', junk);

      expect(t.memory.clearLocal).not.toHaveBeenCalled();
      expect(t.rejected).toEqual([{ reason: 'unknown-token', userId: USER }]);
      // El recuento basura se rechaza con un aviso, sin dar ficha...
      expect(t.previewed).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('alcance que no existe'));
      // ...y el recuento bueno sigue valiendo.
      await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });
      expect(t.memory.clearLocal).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    },
  );

  it('dos confirmaciones a la vez con la misma ficha borran una sola vez', async () => {
    const t = setup();
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    await Promise.all([
      t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' }),
      t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' }),
    ]);

    expect(t.memory.clearLocal).toHaveBeenCalledTimes(1);
    expect(t.cleared).toHaveLength(1);
    expect(t.rejected).toEqual([{ reason: 'unknown-token', userId: USER }]);
  });

  it('una ficha que no es la del último recuento no borra nada', async () => {
    const t = setup();
    await t.bus.emit('memory:clear-preview', { scope: 'today', userId: 'me' });
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    // La del primer recuento ya no vale: se pidió otro, con otro alcance.
    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.memory.clearLocal).not.toHaveBeenCalled();
    expect(t.rejected).toEqual([{ reason: 'unknown-token', userId: USER }]);
  });

  it('la ficha vale una sola vez', async () => {
    const t = setup();
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.memory.clearLocal).toHaveBeenCalledTimes(1);
    expect(t.rejected).toEqual([{ reason: 'unknown-token', userId: USER }]);
  });

  it('una ficha caducada no borra nada', async () => {
    const t = setup();
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    t.advance(60_001);

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.memory.clearLocal).not.toHaveBeenCalled();
    expect(t.rejected).toEqual([{ reason: 'expired', userId: USER }]);
  });

  it('un alcance que no existe no da ficha', async () => {
    const t = setup();

    await t.bus.emit('memory:clear-preview', {
      scope: 'siempre' as unknown as 'all',
      userId: 'me',
    });

    expect(t.previewed).toEqual([]);
    expect(t.memory.countSince).not.toHaveBeenCalled();
  });

  it('contesta en cuanto se borra en local, sin esperar a que Letta se ponga al día', async () => {
    // Letta no termina nunca en este test.
    const t = setup({
      count: 24,
      clearLocal: () => ({ deleted: 24, applied: new Promise<void>(() => undefined) }),
    });
    t.memory.clearPending.mockReturnValue(true);
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.cleared).toEqual([{ scope: 'all', deleted: 24, lettaPending: true, userId: USER }]);
  });

  it('dice los turnos que se borraron de verdad, no los del recuento', async () => {
    // Entre el recuento y la confirmación se dijeron dos turnos más.
    const t = setup({
      count: 24,
      clearLocal: () => ({ deleted: 26, applied: Promise.resolve() }),
    });
    await t.bus.emit('memory:clear-preview', { scope: 'today', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.cleared[0]?.deleted).toBe(26);
  });

  it('si el borrado falla, lo dice y no anuncia que se borró', async () => {
    const t = setup({
      clearLocal: () => {
        throw new Error('disco lleno');
      },
    });
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.cleared).toEqual([]);
    expect(t.rejected).toEqual([{ reason: 'failed', userId: USER }]);
  });

  it('avisa si el borrado aún no ha llegado a Letta', async () => {
    const t = setup();
    t.memory.clearPending.mockReturnValue(true);
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.cleared[0]?.lettaPending).toBe(true);
  });

  it('al soltarlo deja de escuchar', async () => {
    const t = setup();
    t.dispose();

    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    expect(t.previewed).toEqual([]);
  });
});

describe('wireMemoryClear — almacén público y modo público (ADR 0037 §9)', () => {
  const broken = (): never => {
    throw new Error('disco lleno');
  };
  function publicStore(count = 2, clearLocal?: () => { deleted: number; applied: Promise<void> }) {
    return {
      countSince: vi.fn((_since?: string) => count),
      clearLocal: vi.fn(
        clearLocal ??
          ((_options?: { since?: string }) => ({ deleted: count, applied: Promise.resolve() })),
      ),
      clearPending: vi.fn(() => false),
    };
  }

  it('el recuento suma los dos almacenes y dice cuántos turnos son públicos', async () => {
    const publicMemory = publicStore(2);
    const t = setup({ count: 3, extra: { publicMemory } });

    await t.bus.emit('memory:clear-preview', { scope: 'today', userId: 'me' });

    expect(publicMemory.countSince).toHaveBeenCalledWith(MIDNIGHT);
    expect(t.previewed[0]).toMatchObject({ count: 5, publicCount: 2 });
  });

  it('borra los dos almacenes con el mismo alcance y dice cuántos turnos eran públicos', async () => {
    const publicMemory = publicStore(2);
    const t = setup({ count: 3, extra: { publicMemory } });

    await t.bus.emit('memory:clear-preview', { scope: 'today', userId: 'me' });
    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(publicMemory.clearLocal).toHaveBeenCalledWith({ since: MIDNIGHT });
    expect(t.cleared[0]).toMatchObject({ deleted: 5, publicDeleted: 2, lettaPending: false });
    expect(t.cleared[0]).not.toHaveProperty('incomplete');
  });

  it('si el almacén público no se puede vaciar, dice lo que borró y que quedó a medias', async () => {
    const t = setup({ count: 3, extra: { publicMemory: publicStore(2, broken) } });

    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.rejected).toEqual([]);
    expect(t.cleared[0]).toMatchObject({ deleted: 3, publicDeleted: 0, incomplete: true });
  });

  it('si el privado no se puede vaciar, el público no se toca', async () => {
    const publicMemory = publicStore(2);
    const t = setup({ clearLocal: broken, extra: { publicMemory } });

    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(publicMemory.clearLocal).not.toHaveBeenCalled();
    expect(t.cleared).toEqual([]);
    expect(t.rejected).toEqual([{ reason: 'failed', userId: USER }]);
  });

  it('avisa si el borrado del almacén público aún no ha llegado a Letta', async () => {
    const publicMemory = publicStore(2);
    publicMemory.clearPending.mockReturnValue(true);
    const t = setup({ extra: { publicMemory } });

    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.cleared[0]?.lettaPending).toBe(true);
  });

  it('con un modo público puesto no da ni el recuento', async () => {
    const t = setup({ extra: { publicMode: () => true } });

    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    expect(t.previewed).toEqual([]);
    expect(t.memory.countSince).not.toHaveBeenCalled();
    expect(t.rejected).toEqual([{ reason: 'public-mode', userId: USER }]);
  });

  it('una ficha pedida antes de poner el modo público no borra nada y deja de valer', async () => {
    const mode = { public: false };
    const beforeClear = vi.fn(() => Promise.resolve());
    const t = setup({ beforeClear, extra: { publicMode: () => mode.public } });
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    mode.public = true;
    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });
    mode.public = false;
    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.rejected).toEqual([
      { reason: 'public-mode', userId: USER },
      { reason: 'unknown-token', userId: USER },
    ]);
    expect(beforeClear).not.toHaveBeenCalled();
    expect(t.memory.clearLocal).not.toHaveBeenCalled();
  });

  it('si el modo público se pone mientras se corta el repaso, no borra nada', async () => {
    const mode = { public: false };
    const beforeClear = vi.fn(() => {
      mode.public = true;
      return Promise.resolve();
    });
    const t = setup({ beforeClear, extra: { publicMode: () => mode.public } });
    await t.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });

    await t.bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });

    expect(t.rejected).toEqual([{ reason: 'public-mode', userId: USER }]);
    expect(t.memory.clearLocal).not.toHaveBeenCalled();
    expect(t.cleared).toEqual([]);
  });
});
