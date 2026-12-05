import { expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import { InitiativeStore, parseInitiativeConfig } from '@proyecto-shiro/core/node';
import { wireInitiative } from '../../../src/initiative/wire-initiative.js';
import type { CapStatus } from '../../../src/usage/usage-meter.js';

function setup(onTestFinished: (cleanup: () => void) => void) {
  const store = new InitiativeStore({ dbPath: ':memory:' });
  onTestFinished(() => store.close());
  const logger = new Logger('error');
  const warn = vi.spyOn(Logger.prototype, 'warn');
  onTestFinished(() => {
    warn.mockRestore();
  });
  const bus = new EventBus<EventMap>({ logger });
  const changed = vi.fn();
  bus.on('initiative:changed', changed);
  const settings = parseInitiativeConfig({
    level: 'low',
    min_interval_minutes: 45,
    kinds: { greeting: false, silence: true },
  });
  const capStatus = vi.fn<() => CapStatus>().mockReturnValue('under');
  const start = (withStore = true) =>
    wireInitiative({
      bus,
      settings,
      logger,
      capStatus,
      userId: 'owner',
      ...(withStore ? { store } : {}),
    });
  const set = (level: EventMap['initiative:set']['level']) =>
    bus.emit('initiative:set', { level, userId: 'client' });
  return { store, warn, bus, changed, capStatus, start, set };
}

it('aplica el YAML con el almacén vacío y afina los valores del nivel', ({ onTestFinished }) => {
  const { start } = setup(onTestFinished);
  expect(start().regulation()).toEqual({
    level: 'low',
    kinds: new Set(['silence']),
    minIntervalMs: 45 * 60_000,
  });
});

it('da prioridad al nivel guardado, incluso si es apagado', ({ onTestFinished }) => {
  const { start, store } = setup(onTestFinished);
  store.setLevel('off');
  expect(start().regulation()).toEqual({ level: 'off', kinds: new Set() });
});

it('aplica, guarda y anuncia la elección del cliente', async ({ onTestFinished }) => {
  const { start, set, store, changed } = setup(onTestFinished);
  const initiative = start();
  await set('normal');
  expect(initiative.regulation().level).toBe('normal');
  expect(store.getLevel()).toBe('normal');
  expect(changed).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith({ level: 'normal', capReached: false, userId: 'owner' });
});

it('avisa al ignorar un nivel inválido sin guardarlo ni anunciarlo', async ({ onTestFinished }) => {
  const { start, set, store, changed, warn } = setup(onTestFinished);
  const initiative = start();
  // @ts-expect-error El tipo del nivel recibido por el bus puede ser inválido.
  await set('unknown');
  expect(initiative.regulation().level).toBe('low');
  expect(store.getLevel()).toBeUndefined();
  expect(changed).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
});

it('sin almacén arranca apagada y aplica las elecciones en este arranque', async ({
  onTestFinished,
}) => {
  const { start, set, changed, warn } = setup(onTestFinished);
  const initiative = start(false);
  expect(initiative.regulation().level).toBe('off');
  await set('high');
  expect(initiative.regulation().level).toBe('high');
  expect(changed).toHaveBeenCalledWith({ level: 'high', capReached: false, userId: 'owner' });
  expect(warn).toHaveBeenCalledTimes(2);
});

it('arranca apagada si falla la lectura del nivel guardado', ({ onTestFinished }) => {
  const { start, store, warn } = setup(onTestFinished);
  store.close();
  expect(start().regulation().level).toBe('off');
  expect(warn).toHaveBeenCalledTimes(1);
});

it('aplica y anuncia el nuevo nivel aunque falle el guardado', async ({ onTestFinished }) => {
  const { start, set, store, changed, warn } = setup(onTestFinished);
  const initiative = start();
  store.close();
  await set('normal');
  expect(initiative.regulation().level).toBe('normal');
  expect(changed).toHaveBeenCalledWith({ level: 'normal', capReached: false, userId: 'owner' });
  expect(warn).toHaveBeenCalledTimes(1);
});

it('anuncia capReached solo con el estado reached', async ({ onTestFinished }) => {
  const { start, changed, capStatus } = setup(onTestFinished);
  const initiative = start();
  for (const status of ['under', 'reached', 'unknown'] as const) {
    capStatus.mockReturnValue(status);
    await initiative.announce();
    expect(changed).toHaveBeenLastCalledWith({
      level: 'low',
      capReached: status === 'reached',
      userId: 'owner',
    });
  }
});

it('avisa si falla el anuncio y no propaga el error', async ({ onTestFinished }) => {
  const { start, bus, warn } = setup(onTestFinished);
  vi.spyOn(bus, 'emit').mockRejectedValueOnce(new Error('bus cerrado'));
  await expect(start().announce()).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
});

it('deja de atender elecciones al desmontar', async ({ onTestFinished }) => {
  const { start, set, store, changed } = setup(onTestFinished);
  const initiative = start();
  initiative.dispose();
  await set('normal');
  expect(initiative.regulation().level).toBe('low');
  expect(store.getLevel()).toBeUndefined();
  expect(changed).not.toHaveBeenCalled();
});
