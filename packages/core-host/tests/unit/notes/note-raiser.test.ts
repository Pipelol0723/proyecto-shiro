import { Logger, type Note, type SpontaneousKind } from '@proyecto-shiro/core';
import type { NoteStore } from '@proyecto-shiro/core/node';
import { describe, expect, it, vi } from 'vitest';
import { createNoteRaiser } from '../../../src/notes/note-raiser.js';

const now = new Date(2026, 11, 8, 23, 30);
const kinds = new Set<SpontaneousKind>(['date', 'topic']);
const note: Note = {
  id: 'tema-1',
  kind: 'topic',
  text: 'Un tema pendiente de la conversación',
  state: 'open',
  dueOn: '2026-12-08',
  yearly: false,
  importance: 'normal',
  sourceIds: [],
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  raiseCount: 0,
};

function setup() {
  const current = vi.fn<() => readonly Note[]>(() => [note]);
  const store = {
    deferrals: vi.fn<NoteStore['deferrals']>(() => ({})),
    defer: vi.fn<NoteStore['defer']>(),
    markRaised: vi.fn<NoteStore['markRaised']>(() => true),
  };
  const logger = new Logger('error');
  const childLogger = new Logger('error');
  const child = vi.spyOn(logger, 'child').mockReturnValue(childLogger);
  const warn = vi.spyOn(childLogger, 'warn');
  const raiser = createNoteRaiser({ current, store, logger, now: () => now });
  return { current, store, raiser, child, warn };
}

describe('createNoteRaiser', () => {
  it('elige un apunte solo si su tipo está permitido y el almacén no lo tiene aplazado', () => {
    const { raiser, store, child } = setup();

    expect(child).toHaveBeenCalledWith({ module: 'NoteRaiser' });
    expect(raiser.pick(kinds)).toBe(note);
    expect(raiser.pick(new Set(['date']))).toBeUndefined();
    store.deferrals.mockReturnValue({ [note.id]: '2026-12-09' });
    expect(raiser.pick(kinds)).toBeUndefined();
  });

  it('devuelve la versión actual del mismo apunte', () => {
    const { raiser, current } = setup();
    const latest = { ...note, text: 'Apunte corregido' };
    current.mockReturnValue([{ ...note, id: 'otro' }, latest]);

    expect(raiser.refresh(note, kinds)).toBe(latest);
  });

  it('descarta un apunte borrado, cerrado o al que ya no le toca', () => {
    const { raiser, current, store } = setup();

    current.mockReturnValueOnce([]);
    expect(raiser.refresh(note, kinds)).toBeUndefined();
    current.mockReturnValueOnce([{ ...note, state: 'closed' }]);
    expect(raiser.refresh(note, kinds)).toBeUndefined();
    current.mockReturnValueOnce([{ ...note, dueOn: '2026-12-09' }]);
    expect(raiser.refresh(note, kinds)).toBeUndefined();
    store.deferrals.mockReturnValue({ [note.id]: '2026-12-09' });
    expect(raiser.refresh(note, kinds)).toBeUndefined();
  });

  it('aplaza el apunte hasta mañana con el día del calendario local', () => {
    const { raiser, store } = setup();

    raiser.defer(note);

    expect(store.defer).toHaveBeenCalledTimes(1);
    expect(store.defer).toHaveBeenCalledWith(note.id, '2026-12-09', '2026-12-08');
  });

  it('marca el apunte como sacado en el instante actual', () => {
    const { raiser, store } = setup();

    raiser.markRaised(note);

    expect(store.markRaised).toHaveBeenCalledTimes(1);
    expect(store.markRaised).toHaveBeenCalledWith(note.id, now);
  });

  it.each(['current', 'deferrals'] as const)(
    'avisa si falla %s al elegir o volver a comprobar un apunte, sin su texto',
    (source) => {
      const { raiser, current, store, warn } = setup();
      const err = new Error('almacén caído');
      const read = source === 'current' ? current : store.deferrals;
      read.mockImplementation(() => {
        throw err;
      });

      expect(raiser.pick(kinds)).toBeUndefined();
      expect(raiser.refresh(note, kinds)).toBeUndefined();

      expect(warn).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenNthCalledWith(1, expect.any(String), { err });
      expect(warn).toHaveBeenNthCalledWith(2, expect.any(String), { id: note.id, err });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(note.text);
    },
  );

  it.each(['defer', 'markRaised'] as const)(
    'avisa si falla %s en el almacén, sin el texto del apunte',
    (method) => {
      const { raiser, store, warn } = setup();
      const err = new Error('almacén caído');
      store[method].mockImplementation(() => {
        throw err;
      });

      expect(raiser[method](note)).toBeUndefined();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.any(String), { id: note.id, err });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(note.text);
    },
  );
});
