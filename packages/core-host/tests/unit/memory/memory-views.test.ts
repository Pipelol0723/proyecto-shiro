import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemoryEntry, RecentOptions } from '@proyecto-shiro/core';
import {
  createPrivateMemoryView,
  createPublicMemoryView,
  type MemoryStore,
} from '../../../src/memory/memory-views.js';
import { makeLogger } from '../../helpers/pipeline-fakes.js';

function entry(id: string, minute: number, role: MemoryEntry['role'] = 'user'): MemoryEntry {
  return {
    id,
    role,
    text: `texto de ${id}`,
    timestamp: new Date(Date.UTC(2026, 11, 8, 12, minute)).toISOString(),
    userId: 'me',
  };
}

/** Almacén de mentira: guarda en una lista y devuelve por parecido lo que se le diga. */
function makeStore(saved: MemoryEntry[] = [], similar: MemoryEntry[] = []) {
  return {
    saved,
    save: vi.fn((item: MemoryEntry) => {
      saved.push(item);
      return Promise.resolve();
    }),
    getRecent: vi.fn((_userId: string, limit: number, options?: RecentOptions) =>
      Promise.resolve(saved.filter((item) => item.id !== options?.excludeId).slice(-limit)),
    ),
    searchSemantic: vi.fn((_query: string, _userId: string, limit: number) =>
      Promise.resolve(similar.slice(0, limit)),
    ),
    countSince: vi.fn(() => saved.length),
  } satisfies MemoryStore & { saved: MemoryEntry[] };
}

function privateView(privateStore: MemoryStore, publicStore: MemoryStore, publicSemanticLimit = 2) {
  return createPrivateMemoryView({
    privateStore,
    publicStore,
    publicSemanticLimit,
    publicTimeoutMs: 800,
    logger: makeLogger(),
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('la vista privada', () => {
  it('guarda solo en el almacén privado', async () => {
    const privateStore = makeStore();
    const publicStore = makeStore();
    const view = privateView(privateStore, publicStore);

    await view.save(entry('a', 1));

    expect(view.scope).toBe('private');
    expect(privateStore.saved.map((item) => item.id)).toStrictEqual(['a']);
    expect(publicStore.save).not.toHaveBeenCalled();
  });

  it('lo reciente son los últimos entre los dos almacenes, por hora, y cada uno dice de dónde salió', async () => {
    const privateStore = makeStore([entry('p1', 1), entry('p2', 3), entry('p3', 5)]);
    const publicStore = makeStore([entry('q1', 2), entry('q2', 4)]);
    const view = privateView(privateStore, publicStore);

    const recent = await view.getRecent('me', 4, { excludeId: 'p3' });

    expect(recent.map((item) => [item.id, item.scope])).toStrictEqual([
      ['p1', 'private'],
      ['q1', 'public'],
      ['p2', 'private'],
      ['q2', 'public'],
    ]);
    expect(privateStore.getRecent).toHaveBeenCalledWith('me', 4, { excludeId: 'p3' });
    expect(publicStore.getRecent).toHaveBeenCalledWith('me', 4);
  });

  it('con más entradas que el límite, se queda con las más recientes', async () => {
    const privateStore = makeStore([entry('p1', 1), entry('p2', 3)]);
    const publicStore = makeStore([entry('q1', 2), entry('q2', 4)]);

    const recent = await privateView(privateStore, publicStore).getRecent('me', 2);

    expect(recent.map((item) => item.id)).toStrictEqual(['p2', 'q2']);
  });

  it('a igual hora, lo privado va antes', async () => {
    const privateStore = makeStore([entry('p1', 1)]);
    const publicStore = makeStore([entry('q1', 1)]);

    const recent = await privateView(privateStore, publicStore).getRecent('me', 5);

    expect(recent.map((item) => item.id)).toStrictEqual(['p1', 'q1']);
  });

  it('con el almacén público vacío no le pregunta nada', async () => {
    const privateStore = makeStore([entry('p1', 1)]);
    const publicStore = makeStore();
    const view = privateView(privateStore, publicStore);

    const recent = await view.getRecent('me', 5);
    await view.searchSemantic('hola', 'me', 4);

    expect(recent).toStrictEqual([{ ...entry('p1', 1), scope: 'private' }]);
    expect(publicStore.getRecent).not.toHaveBeenCalled();
    expect(publicStore.searchSemantic).not.toHaveBeenCalled();
  });

  it('si el almacén público falla, lo reciente es lo privado', async () => {
    const privateStore = makeStore([entry('p1', 1)]);
    const publicStore = makeStore([entry('q1', 2)]);
    publicStore.getRecent.mockRejectedValue(new Error('base cerrada'));

    const recent = await privateView(privateStore, publicStore).getRecent('me', 5);

    expect(recent.map((item) => item.id)).toStrictEqual(['p1']);
  });

  it('lo parecido se pide a cada almacén por separado, con su límite', async () => {
    const privateStore = makeStore([], [entry('p1', 1), entry('p2', 2)]);
    const publicStore = makeStore([entry('q0', 0)], [entry('q1', 3), entry('q2', 4)]);
    const view = privateView(privateStore, publicStore);

    const similar = await view.searchSemantic('monitores', 'me', 4);

    expect(view.publicSemanticLimit).toBe(2);
    expect(privateStore.searchSemantic).toHaveBeenCalledWith('monitores', 'me', 4);
    expect(publicStore.searchSemantic).toHaveBeenCalledWith('monitores', 'me', 3);
    expect(similar.map((item) => [item.id, item.scope])).toStrictEqual([
      ['p1', 'private'],
      ['p2', 'private'],
      ['q1', 'public'],
      ['q2', 'public'],
    ]);
  });

  it('con el límite público a cero no busca en el almacén público', async () => {
    const privateStore = makeStore([], [entry('p1', 1)]);
    const publicStore = makeStore([entry('q0', 0)], [entry('q1', 3)]);

    const similar = await privateView(privateStore, publicStore, 0).searchSemantic('x', 'me', 4);

    expect(similar.map((item) => item.id)).toStrictEqual(['p1']);
    expect(publicStore.searchSemantic).not.toHaveBeenCalled();
  });

  it('si la búsqueda pública tarda, devuelve lo privado sin esperarla', async () => {
    vi.useFakeTimers();
    const privateStore = makeStore([], [entry('p1', 1)]);
    const publicStore = makeStore([entry('q0', 0)]);
    publicStore.searchSemantic.mockReturnValue(new Promise<MemoryEntry[]>(() => undefined));

    const searching = privateView(privateStore, publicStore).searchSemantic('x', 'me', 4);
    await vi.advanceTimersByTimeAsync(800);

    await expect(searching).resolves.toStrictEqual([{ ...entry('p1', 1), scope: 'private' }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('si la búsqueda pública falla, devuelve lo privado', async () => {
    vi.useFakeTimers();
    const privateStore = makeStore([], [entry('p1', 1)]);
    const publicStore = makeStore([entry('q0', 0)]);
    publicStore.searchSemantic.mockRejectedValue(new Error('Letta caído'));

    const similar = await privateView(privateStore, publicStore).searchSemantic('x', 'me', 4);

    expect(similar.map((item) => item.id)).toStrictEqual(['p1']);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('la vista pública', () => {
  it('solo conoce el almacén público: guarda y lee ahí', async () => {
    const publicStore = makeStore([entry('q1', 1)], [entry('q2', 2)]);
    const view = createPublicMemoryView({ publicStore });

    await view.save(entry('q3', 3));
    const recent = await view.getRecent('me', 5, { excludeId: 'q3' });
    const similar = await view.searchSemantic('x', 'me', 4);

    expect(view.scope).toBe('public');
    expect(view.publicSemanticLimit).toBe(0);
    expect(publicStore.saved.map((item) => item.id)).toStrictEqual(['q1', 'q3']);
    expect(recent).toStrictEqual([{ ...entry('q1', 1), scope: 'public' }]);
    expect(publicStore.getRecent).toHaveBeenCalledWith('me', 5, { excludeId: 'q3' });
    expect(similar).toStrictEqual([{ ...entry('q2', 2), scope: 'public' }]);
    expect(publicStore.searchSemantic).toHaveBeenCalledWith('x', 'me', 4);
  });

  it('con un almacén sin búsqueda por parecido, no devuelve nada', async () => {
    const { save, getRecent, countSince } = makeStore([entry('q1', 1)]);
    const view = createPublicMemoryView({ publicStore: { save, getRecent, countSince } });

    await expect(view.searchSemantic('x', 'me', 4)).resolves.toStrictEqual([]);
  });
});

describe('la vista privada — avisos', () => {
  it('si la búsqueda pública agota su plazo, queda dicho en el log', async () => {
    vi.useFakeTimers();
    const logger = makeLogger();
    const child = logger.child({ module: 'memory-views' });
    vi.spyOn(logger, 'child').mockReturnValue(child);
    const warn = vi.spyOn(child, 'warn').mockImplementation(() => undefined);
    const publicStore = makeStore([entry('q0', 0)]);
    publicStore.searchSemantic.mockReturnValue(new Promise<MemoryEntry[]>(() => undefined));
    const view = createPrivateMemoryView({
      privateStore: makeStore(),
      publicStore,
      publicSemanticLimit: 2,
      publicTimeoutMs: 800,
      logger,
    });

    const searching = view.searchSemantic('x', 'me', 4);
    await vi.advanceTimersByTimeAsync(800);
    await searching;

    expect(warn).toHaveBeenCalledWith(
      'la búsqueda por parecido del almacén público superó 800 ms: va sin recuerdos públicos parecidos',
    );
  });
});
