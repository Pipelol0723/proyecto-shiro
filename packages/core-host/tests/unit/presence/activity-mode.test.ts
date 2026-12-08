/**
 * El modo de actividad del dueño (ADR 0035 §3 y ADR 0037 §6): de dónde sale,
 * cómo se cambia y en qué orden se confirma un modo público.
 */

import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '@proyecto-shiro/core';
import type { ActivityMode, EventMap, MemoryScope } from '@proyecto-shiro/core';
import { createActivityMode } from '../../../src/presence/activity-mode.js';
import { deferred, makeLogger, type Deferred } from '../../helpers/pipeline-fakes.js';

interface SetupOptions {
  publicModes?: ActivityMode[];
  /** Lo guardado de un arranque anterior. `unreadable`: leerlo falla. `missing`: no hay dónde guardar. */
  stored?: ActivityMode | 'unreadable' | 'missing';
  /** Si se pasa, cortar los turnos privados no acaba hasta resolverla. */
  cancelGate?: Deferred;
}

function setup(options: SetupOptions = {}) {
  const bus = new EventBus<EventMap>({ logger: makeLogger() });
  const log: string[] = [];
  const changed: EventMap['presence:changed'][] = [];
  bus.on('presence:changed', (payload) => {
    changed.push(payload);
    log.push(`changed ${payload.activity} ${payload.scope}`);
  });
  const saved: ActivityMode[] = [];
  const store = {
    getActivity: vi.fn((): ActivityMode | undefined => {
      if (options.stored === 'unreadable') throw new Error('base cerrada');
      return options.stored === 'missing' ? undefined : options.stored;
    }),
    setActivity: vi.fn((mode: ActivityMode) => {
      saved.push(mode);
    }),
  };
  const cancelPrivateTurns = vi.fn(async () => {
    log.push('cancel');
    await options.cancelGate?.promise;
  });
  const onScopeChanged = vi.fn((scope: MemoryScope) => {
    log.push(`scope ${scope}`);
  });
  const activity = createActivityMode({
    bus,
    publicModes: options.publicModes ?? ['streaming'],
    ...(options.stored === 'missing' ? {} : { store }),
    cancelPrivateTurns,
    onScopeChanged,
    userId: 'u1',
    logger: makeLogger(),
  });
  const set = (mode: unknown): Promise<void> =>
    bus.emit('presence:set', {
      action: 'activity',
      activity: mode as ActivityMode,
      userId: 'u1',
    });
  return { bus, log, changed, store, saved, cancelPrivateTurns, onScopeChanged, activity, set };
}

describe('modo de actividad', () => {
  it('sin nada guardado empieza sin modo, y lo anuncia cuando se le pide', async () => {
    const { activity, changed } = setup();

    expect(activity.get()).toBe('none');
    expect(activity.scope()).toBe('private');
    await activity.announce();

    expect(changed).toEqual([
      { state: 'awake', activity: 'none', reason: 'activity', scope: 'private', userId: 'u1' },
    ]);
  });

  it('arranca con el modo guardado: un reinicio en mitad de un directo sigue en público', () => {
    const { activity } = setup({ stored: 'streaming' });

    expect(activity.get()).toBe('streaming');
    expect(activity.scope()).toBe('public');
  });

  it.each(['unreadable', 'missing'] as const)(
    'si lo guardado no se puede leer (%s), arranca en directo: no sabe si había un modo público',
    (stored) => {
      const { activity } = setup({ stored });

      expect(activity.get()).toBe('streaming');
      expect(activity.scope()).toBe('public');
    },
  );

  it('si lo guardado no se puede leer y ningún modo es público, arranca sin modo', () => {
    const { activity } = setup({ stored: 'unreadable', publicModes: [] });

    expect(activity.get()).toBe('none');
    expect(activity.scope()).toBe('private');
  });

  it('al poner un modo público corta los turnos privados y solo entonces lo confirma', async () => {
    const cancelGate = deferred();
    const { activity, log, saved, set } = setup({ cancelGate });

    const setting = set('streaming');
    await vi.waitFor(() => {
      expect(log).toEqual(['cancel']);
    });
    // Desde ya, los turnos que se acepten son públicos, y el modo está guardado.
    expect(activity.scope()).toBe('public');
    expect(saved).toEqual(['streaming']);

    cancelGate.resolve();
    await setting;

    expect(log).toEqual(['cancel', 'changed streaming public', 'scope public']);
  });

  it('un anuncio pedido con el corte a medias no confirma el modo público antes de tiempo', async () => {
    const cancelGate = deferred();
    const { activity, changed, log, set } = setup({ cancelGate });

    const setting = set('streaming');
    await vi.waitFor(() => {
      expect(log).toEqual(['cancel']);
    });
    // Un cliente que se conecta ahora pide el anuncio, y el anuncio llega a todos.
    await activity.announce();
    expect(changed).toEqual([]);

    cancelGate.resolve();
    await setting;

    expect(log).toEqual(['cancel', 'changed streaming public', 'scope public']);
  });

  it('un modo que no es público se anuncia sin cortar nada ni cambiar de ámbito', async () => {
    const { activity, log, cancelPrivateTurns, onScopeChanged, set } = setup();

    await set('gaming');

    expect(activity.get()).toBe('gaming');
    expect(activity.scope()).toBe('private');
    expect(log).toEqual(['changed gaming private']);
    expect(cancelPrivateTurns).not.toHaveBeenCalled();
    expect(onScopeChanged).not.toHaveBeenCalled();
  });

  it('el ajuste decide qué modos son públicos', async () => {
    const { activity, log, set } = setup({ publicModes: ['gaming', 'streaming'] });

    await set('gaming');
    expect(activity.scope()).toBe('public');
    // De un modo público a otro no hay turnos privados que cortar.
    await set('streaming');

    expect(log).toEqual([
      'cancel',
      'changed gaming public',
      'scope public',
      'changed streaming public',
    ]);
  });

  it('al quitar el modo público vuelve a privado y avisa del cambio de ámbito', async () => {
    const { activity, log, saved, set } = setup({ stored: 'streaming' });

    await set('none');

    expect(activity.scope()).toBe('private');
    expect(saved).toEqual(['none']);
    expect(log).toEqual(['changed none private', 'scope private']);
  });

  it('pedir el modo que ya está puesto lo vuelve a anunciar, sin cortar nada', async () => {
    const { log, cancelPrivateTurns, onScopeChanged, set } = setup({ stored: 'streaming' });

    await set('streaming');

    expect(log).toEqual(['changed streaming public']);
    expect(cancelPrivateTurns).not.toHaveBeenCalled();
    expect(onScopeChanged).not.toHaveBeenCalled();
  });

  it('el modo de un arranque a prueba de fallos se guarda cuando el dueño lo confirma', async () => {
    const { activity, saved, set } = setup({ stored: 'unreadable' });
    expect(activity.get()).toBe('streaming');

    await set('streaming');

    // Sin esto, el siguiente arranque leería «sin modo» en mitad del directo.
    expect(saved).toEqual(['streaming']);
  });

  it('dos cambios seguidos se aplican de uno en uno, en orden', async () => {
    const cancelGate = deferred();
    const { activity, log, set } = setup({ cancelGate });

    const first = set('streaming');
    const second = set('none');
    await vi.waitFor(() => {
      expect(log).toEqual(['cancel']);
    });
    cancelGate.resolve();
    await Promise.all([first, second]);

    expect(activity.get()).toBe('none');
    expect(log).toEqual([
      'cancel',
      'changed streaming public',
      'scope public',
      'changed none private',
      'scope private',
    ]);
  });

  it.each([
    ['un modo que no existe', { action: 'activity', activity: 'en-vivo' }],
    ['sin modo', { action: 'activity' }],
    ['dormir, que llega con AV-4', { action: 'sleep' }],
    ['despertar, que llega con AV-4', { action: 'wake' }],
  ])('ignora %s', async (_name, payload) => {
    const { activity, bus, log, saved } = setup();

    await bus.emit('presence:set', { ...payload, userId: 'u1' } as EventMap['presence:set']);

    expect(activity.get()).toBe('none');
    expect(log).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('si no se puede guardar, el modo vale igual para este arranque', async () => {
    const { activity, log, store, set } = setup();
    store.setActivity.mockImplementation(() => {
      throw new Error('disco lleno');
    });

    await set('streaming');

    expect(activity.scope()).toBe('public');
    expect(log).toEqual(['cancel', 'changed streaming public', 'scope public']);
  });

  it('si cortar los turnos falla, el modo público se confirma igual', async () => {
    const { activity, log, cancelPrivateTurns, set } = setup();
    cancelPrivateTurns.mockRejectedValue(new Error('cola cerrada'));

    await set('streaming');

    expect(activity.scope()).toBe('public');
    expect(log).toEqual(['changed streaming public', 'scope public']);
  });

  it('al cerrarse deja de atender', async () => {
    const { activity, log, set } = setup();

    activity.dispose();
    await set('streaming');

    expect(activity.get()).toBe('none');
    expect(log).toEqual([]);
  });
});
