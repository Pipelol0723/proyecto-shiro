import { expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import { LocalMemory } from '@proyecto-shiro/core/node';
import { wireNotes } from '../../../src/notes/wire-notes.js';

function setup(onTestFinished: (cleanup: () => void) => void, hidden?: () => boolean) {
  const local = new LocalMemory({ dbPath: ':memory:' });
  const { notes } = local;
  const logger = new Logger('error');
  const warn = vi.spyOn(Logger.prototype, 'warn');
  const bus = new EventBus<EventMap>({ logger });
  const reported = vi.fn();
  bus.on('notes:reported', reported);
  const wiring = wireNotes({
    bus,
    notes,
    now: () => new Date(2026, 11, 7, 12),
    userId: 'owner',
    logger,
    ...(hidden !== undefined ? { hidden } : {}),
  });
  onTestFinished(() => {
    wiring.dispose();
    local.close();
    warn.mockRestore();
  });

  const { opened } = notes.apply([{ op: 'open', kind: 'topic', text: 'Un tema pendiente' }], {
    today: '2026-12-01',
    now: new Date(2026, 11, 1, 12),
  });
  const [note] = opened;
  if (!note) throw new Error('no se pudo abrir el apunte de prueba');

  const requestDelete = (id: string) => bus.emit('notes:delete', { id, userId: 'client' });
  const cleared = () =>
    bus.emit('memory:cleared', { scope: 'all', deleted: 0, lettaPending: false, userId: 'owner' });
  return { notes, note, wiring, bus, warn, reported, requestDelete, cleared };
}

it('anuncia los apuntes abiertos', async ({ onTestFinished }) => {
  const { notes, note, wiring, reported } = setup(onTestFinished);
  const { opened } = notes.apply([{ op: 'open', kind: 'topic', text: 'Un tema resuelto' }], {
    today: '2026-12-01',
  });
  const [closed] = opened;
  if (!closed) throw new Error('no se pudo abrir el apunte de prueba');
  notes.apply([{ op: 'close', id: closed.id, state: 'closed' }], { today: '2026-12-01' });

  await wiring.announce();
  expect(reported).toHaveBeenCalledWith({ notes: [note], userId: 'owner' });
});

it('cierra las fechas vencidas antes de anunciar', async ({ onTestFinished }) => {
  const { notes, note, wiring, reported } = setup(onTestFinished);
  const { opened } = notes.apply(
    [{ op: 'open', kind: 'date', text: 'Una cita', dueOn: '2026-12-02' }],
    { today: '2026-12-01' },
  );
  expect(notes.open()).toHaveLength(2);

  await wiring.announce();
  expect(reported).toHaveBeenCalledWith({ notes: [note], userId: 'owner' });
  expect(notes.get(opened[0]?.id ?? '')?.state).toBe('closed');
});

it('borra el apunte pedido y vuelve a anunciar', async ({ onTestFinished }) => {
  const { notes, note, reported, requestDelete } = setup(onTestFinished);
  await requestDelete(note.id);
  expect(notes.get(note.id)).toBeUndefined();
  expect(reported).toHaveBeenCalledWith({ notes: [], userId: 'owner' });
});

it('vuelve a anunciar si el apunte pedido no existe', async ({ onTestFinished }) => {
  const { note, reported, requestDelete, warn } = setup(onTestFinished);
  await requestDelete('inexistente');
  expect(reported).toHaveBeenCalledWith({ notes: [note], userId: 'owner' });
  expect(warn).not.toHaveBeenCalled();
});

it.for([123, '', 'a'.repeat(101)])(
  'ignora un identificador inválido (%#) y no anuncia',
  async (id, { onTestFinished }) => {
    const { notes, note, reported, requestDelete, warn } = setup(onTestFinished);
    const remove = vi.spyOn(notes, 'delete');
    // @ts-expect-error El bus puede recibir un identificador que no sea texto.
    await requestDelete(id);
    expect(remove).not.toHaveBeenCalled();
    expect(notes.open()).toEqual([note]);
    expect(reported).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('se ignora un notes:delete con un identificador inválido');
  },
);

it('vuelve a anunciar aunque falle el borrado', async ({ onTestFinished }) => {
  const { notes, note, reported, requestDelete, warn } = setup(onTestFinished);
  const err = new Error('falló el borrado');
  vi.spyOn(notes, 'delete').mockImplementationOnce(() => {
    throw err;
  });

  await requestDelete(note.id);
  expect(warn).toHaveBeenCalledWith('no se pudo borrar el apunte', { err });
  expect(reported).toHaveBeenCalledWith({ notes: [note], userId: 'owner' });
});

it('vuelve a anunciar después de vaciar la memoria', async ({ onTestFinished }) => {
  const { notes, note, reported, cleared } = setup(onTestFinished);
  notes.delete(note.id);
  await cleared();
  expect(reported).toHaveBeenCalledWith({ notes: [], userId: 'owner' });
});

it('devuelve y anuncia una lista vacía si falla la lectura', async ({ onTestFinished }) => {
  const { notes, wiring, reported, warn } = setup(onTestFinished);
  vi.spyOn(notes, 'open').mockImplementation(() => {
    throw new Error('falló la lectura');
  });

  expect(wiring.current()).toEqual([]);
  await expect(wiring.announce()).resolves.toBeUndefined();
  expect(reported).toHaveBeenCalledWith({ notes: [], userId: 'owner' });
  expect(warn).toHaveBeenCalledTimes(2);
});

it('avisa si falla el anuncio y no propaga el error', async ({ onTestFinished }) => {
  const { bus, wiring, warn } = setup(onTestFinished);
  const err = new Error('bus cerrado');
  vi.spyOn(bus, 'emit').mockRejectedValueOnce(err);

  await expect(wiring.announce()).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledWith('no se pudieron anunciar los apuntes', { err });
});

it('deja de escuchar el borrado y el vaciado al desmontar', async ({ onTestFinished }) => {
  const { notes, note, wiring, reported, requestDelete, cleared } = setup(onTestFinished);
  wiring.dispose();
  await requestDelete(note.id);
  await cleared();
  expect(notes.open()).toEqual([note]);
  expect(reported).not.toHaveBeenCalled();
});

it('mientras están ocultos anuncia una lista vacía, y los apuntes siguen ahí', async ({
  onTestFinished,
}) => {
  const state = { hidden: true };
  const { note, wiring, reported } = setup(onTestFinished, () => state.hidden);

  await wiring.announce();
  expect(reported).toHaveBeenLastCalledWith({ notes: [], userId: 'owner' });
  expect(wiring.current()).toEqual([note]);

  state.hidden = false;
  await wiring.announce();
  expect(reported).toHaveBeenLastCalledWith({ notes: [note], userId: 'owner' });
});
