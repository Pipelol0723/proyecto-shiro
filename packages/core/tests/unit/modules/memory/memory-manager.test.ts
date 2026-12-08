/**
 * Tests del MemoryManager.
 *
 * Estrategia: LocalMemory real con DB `:memory:` (verifica que el WAL
 * funciona de verdad), LettaMemory mockeado con `vi.fn` por método
 * (controlamos qué responde Letta sin tocar red).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MemoryManager,
  MemoryManagerConfigSchema,
  MemoryManagerError,
  inspectLettaSync,
  reindexFromLocal,
} from '../../../../src/modules/memory/memory-manager.js';
import { LocalMemory } from '../../../../src/modules/memory/local-memory.js';
import { LettaMemory, type LettaClientLike } from '../../../../src/modules/memory/letta-memory.js';
import { Logger } from '../../../../src/core/logger.js';
import type { ModuleDeps } from '../../../../src/core/module-loader.js';
import type { MemoryEntry } from '../../../../src/interfaces/IMemoryModule.js';

const USER = 'pipe';

function makeDeps(): ModuleDeps {
  const logger = new Logger('error', { module: 'test' });
  return {
    logger,
    bus: {
      emit: vi.fn(),
      on: vi.fn(),
    } as unknown as ModuleDeps['bus'],
  };
}

function makeEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: overrides.id ?? 'uuid-1',
    role: overrides.role ?? 'user',
    text: overrides.text ?? 'hola',
    timestamp: overrides.timestamp ?? '2026-05-29T12:00:00.000Z',
    userId: overrides.userId ?? USER,
    ...(overrides.metadata !== undefined ? { metadata: overrides.metadata } : {}),
  };
}

/** Cliente SDK falso (no toca red). Métodos benignos por defecto. */
function stubClient(): LettaClientLike {
  return {
    health: vi.fn().mockResolvedValue({ status: 'ok', version: 'test' }),
    agents: {
      create: vi.fn().mockResolvedValue({ id: 'agent-provisioned' }),
      retrieve: vi.fn().mockResolvedValue({ id: 'x' }),
      passages: {
        create: vi.fn().mockResolvedValue([]),
        list: vi.fn().mockResolvedValue([]),
        search: vi.fn().mockResolvedValue({ count: 0, results: [] }),
        delete: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
}

/** LettaMemory real con cliente SDK stub. Los tests espían sus métodos. */
function makeLetta(
  lettaConfig: { base_url: string; agent_id: string } = {
    base_url: 'http://localhost:8283',
    agent_id: 'test-agent',
  },
): LettaMemory {
  return new LettaMemory(lettaConfig, makeDeps(), stubClient());
}

const BASE_CONFIG = {
  user_id: USER,
  letta: {
    base_url: 'http://localhost:8283',
    agent_id: 'test-agent',
  },
  local: { db_path: ':memory:' },
  drainer: { interval_ms: 60_000, batch_size: 10 },
};

describe('MemoryManagerConfigSchema', () => {
  it('aplica defaults para user_id, local, drainer', () => {
    const result = MemoryManagerConfigSchema.parse({
      letta: { agent_id: 'a' },
    });
    expect(result.user_id).toBe('default');
    expect(result.local.db_path).toBe('./data/memory.db');
    expect(result.drainer.interval_ms).toBe(5_000);
    expect(result.drainer.batch_size).toBe(100);
  });

  it('acepta letta.agent_id vacío (modo auto-provisión)', () => {
    const result = MemoryManagerConfigSchema.parse({ letta: {} });
    expect(result.letta.agent_id).toBe('');
  });
});

describe('MemoryManager', () => {
  let manager: MemoryManager;
  let local: LocalMemory;
  let letta: LettaMemory;

  beforeEach(() => {
    local = new LocalMemory({ dbPath: ':memory:' });
    letta = makeLetta();
    manager = new MemoryManager(BASE_CONFIG, makeDeps(), { local, letta });
  });

  afterEach(async () => {
    await manager.stop();
    vi.restoreAllMocks();
  });

  describe('constructor', () => {
    it('lanza MemoryManagerError si config inválida', () => {
      expect(
        () =>
          new MemoryManager({ letta: { base_url: 'no-es-url' } }, makeDeps(), {
            local,
            letta,
          }),
      ).toThrow(MemoryManagerError);
    });

    it('dice en qué archivo guarda la memoria local, para quien la copia', () => {
      const withPath = new MemoryManager(
        { ...BASE_CONFIG, local: { db_path: './datos/memoria.db' } },
        makeDeps(),
        { local, letta },
      );

      expect(withPath.getLocalDbPath()).toBe('./datos/memoria.db');
    });

    it('expone el almacén de apuntes del SQLite local', () => {
      const { opened } = manager.notes.apply(
        [{ op: 'open', kind: 'topic', text: 'Un tema pendiente' }],
        { today: '2026-12-07' },
      );

      expect(opened).toHaveLength(1);
      expect(manager.notes).toBe(local.notes);
      expect(manager.notes.open()).toEqual(opened);
    });

    it('expone id determinista por user_id', () => {
      expect(manager.id).toBe(`memory:manager:${USER}`);
    });

    it('arranca con lettaUp=false antes de start()', () => {
      expect(manager.isLettaUp()).toBe(false);
    });
  });

  describe('save', () => {
    it('siempre persiste a LocalMemory aunque Letta esté down', async () => {
      // lettaUp = false (no se llamó start()).
      await manager.save(makeEntry({ id: 'x' }));
      expect(local.pendingCount()).toBe(1);
    });

    it('si Letta está arriba, hace push inmediato y marca synced', async () => {
      // Forzar lettaUp=true: stub del ping.
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      const saveSpy = vi.spyOn(letta, 'save').mockResolvedValue();
      await manager.runDrainerOnce(); // checkLetta dentro
      expect(manager.isLettaUp()).toBe(true);

      await manager.save(makeEntry({ id: 'sync-me' }));

      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(local.pendingCount()).toBe(0);
    });

    it('si el push inmediato a Letta falla, queda en el WAL como pendiente', async () => {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      vi.spyOn(letta, 'save').mockRejectedValue(new Error('network'));
      await manager.runDrainerOnce();

      await manager.save(makeEntry({ id: 'stuck' }));

      expect(local.pendingCount()).toBe(1);
      // El push falló pero Letta sigue "up": el estado lo decide el ping, no
      // un push lento (cold-start de embeddings). Ver ADR 0018.
      expect(manager.isLettaUp()).toBe(true);
    });
  });

  describe('getRecent (desde SQLite, P-10)', () => {
    async function seed(): Promise<void> {
      for (let i = 1; i <= 4; i += 1) {
        await manager.save(
          makeEntry({
            id: `m${String(i)}`,
            role: i % 2 === 1 ? 'user' : 'assistant',
            timestamp: `2026-05-29T12:00:0${String(i)}.000Z`,
          }),
        );
      }
    }

    it('con Letta caído devuelve los últimos turnos, que están en SQLite', async () => {
      await seed();
      expect(manager.isLettaUp()).toBe(false);

      const recent = await manager.getRecent(USER, 3);

      expect(recent.map((e) => e.id)).toEqual(['m2', 'm3', 'm4']);
    });

    it('con Letta arriba tampoco se lo pide a Letta, y ve lo que aún no se ha sincronizado', async () => {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      // El push a Letta falla: los turnos se quedan pendientes en SQLite.
      vi.spyOn(letta, 'save').mockRejectedValue(new Error('lento'));
      const recentSpy = vi.spyOn(letta, 'getRecent');
      await manager.runDrainerOnce();
      expect(manager.isLettaUp()).toBe(true);
      await seed();

      const recent = await manager.getRecent(USER, 2);

      expect(recent.map((e) => e.id)).toEqual(['m3', 'm4']);
      expect(recentSpy).not.toHaveBeenCalled();
    });

    it('no separa por usuario: es la memoria de un solo dueño', async () => {
      // El cliente habla como «me» y el servidor guarda lo suyo con el
      // usuario de la config. Letta nunca los separó; SQLite tampoco debe.
      await manager.save(
        makeEntry({ id: 'cliente', userId: 'me', timestamp: '2026-05-29T12:00:01.000Z' }),
      );
      await manager.save(
        makeEntry({ id: 'servidor', userId: 'default', timestamp: '2026-05-29T12:00:02.000Z' }),
      );

      expect((await manager.getRecent('default', 10)).map((e) => e.id)).toEqual([
        'cliente',
        'servidor',
      ]);
      expect((await manager.getRecent('me', 10)).map((e) => e.id)).toEqual(['cliente', 'servidor']);
    });

    it('excluye el turno que se le indica', async () => {
      await seed();
      const recent = await manager.getRecent(USER, 2, { excludeId: 'm4' });
      expect(recent.map((e) => e.id)).toEqual(['m2', 'm3']);
    });
  });

  describe('query', () => {
    it.each(['sin arrancar', 'caído'])('devuelve lo de SQLite con Letta %s', async (state) => {
      const ping = vi.spyOn(letta, 'ping').mockResolvedValue(false);
      if (state === 'caído') await manager.runDrainerOnce();
      ping.mockClear();
      const getRecent = vi.spyOn(letta, 'getRecent');
      const searchSemantic = vi.spyOn(letta, 'searchSemantic');
      const query = vi.spyOn(local, 'query');
      const reply = makeEntry({ id: 'respuesta', role: 'assistant' });
      local.save(makeEntry());
      local.save(reply);
      const filter = { roles: ['assistant'], limit: 1 } as const;

      await expect(manager.query(filter)).resolves.toEqual([reply]);
      expect(query).toHaveBeenCalledWith(filter);
      expect(ping).not.toHaveBeenCalled();
      expect(getRecent).not.toHaveBeenCalled();
      expect(searchSemantic).not.toHaveBeenCalled();
    });

    it('si la lectura local falla, lo dice: no devuelve una lista vacía', async () => {
      vi.spyOn(local, 'query').mockImplementation(() => {
        throw new Error('falló SQLite');
      });

      await expect(manager.query({ limit: 1 })).rejects.toThrow('falló SQLite');
    });

    it('avisa al llamador si el cursor no existe', async () => {
      await expect(manager.query({ afterId: 'cursor-perdido', limit: 1 })).rejects.toThrow(
        'No existe la entrada de memoria con id cursor-perdido',
      );
    });
  });

  describe('searchSemantic (Letta)', () => {
    it('devuelve [] sin llamar a Letta cuando lettaUp=false', async () => {
      const searchSpy = vi.spyOn(letta, 'searchSemantic');

      expect(await manager.searchSemantic('q', USER, 5)).toEqual([]);

      expect(searchSpy).not.toHaveBeenCalled();
    });

    it('delega a Letta cuando está arriba', async () => {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      const searchSpy = vi
        .spyOn(letta, 'searchSemantic')
        .mockResolvedValue([makeEntry({ id: 'semantic' })]);
      await manager.runDrainerOnce();

      const semantic = await manager.searchSemantic('query', USER, 3);
      expect(searchSpy).toHaveBeenCalledWith('query', USER, 3);
      expect(semantic[0]?.id).toBe('semantic');
    });

    it('si Letta falla durante la búsqueda, devuelve [] sin lanzar (no marca down)', async () => {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      vi.spyOn(letta, 'searchSemantic').mockRejectedValue(new Error('500'));
      await manager.runDrainerOnce();
      expect(manager.isLettaUp()).toBe(true);

      expect(await manager.searchSemantic('q', USER, 5)).toEqual([]);
      // Una lectura fallida no tumba el estado: lo decide el ping (checkLetta).
      expect(manager.isLettaUp()).toBe(true);
    });
  });

  describe('clear', () => {
    it('borra siempre en local', async () => {
      await manager.save(makeEntry({ id: 'a' }));
      await manager.clear(USER);
      expect(local.pendingCount()).toBe(0);
    });

    it('borra toda la conversación, la guardara quien la guardara, y conserva el agente', async () => {
      // El cliente guarda como «me» y el servidor como el usuario de la config.
      await manager.save(makeEntry({ id: 'cliente', userId: 'me' }));
      await manager.save(makeEntry({ id: 'servidor', userId: 'default' }));
      local.setMeta('letta_agent_id', 'agent-1');

      await manager.clear('default');

      expect(await manager.getRecent('default', 10)).toEqual([]);
      expect(local.stats().turns).toBe(0);
      // Lo que no es conversación se queda: sin esto Letta se reprovisionaría.
      expect(local.getMeta('letta_agent_id')).toBe('agent-1');
    });

    it('si Letta está arriba también borra allí', async () => {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      const clearSpy = vi.spyOn(letta, 'clear').mockResolvedValue();
      await manager.runDrainerOnce();

      await manager.clear(USER);
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(clearSpy).toHaveBeenCalledWith(USER);
    });

    it('si Letta está down, solo borra local (no lanza)', async () => {
      const clearSpy = vi.spyOn(letta, 'clear');
      await manager.save(makeEntry({ id: 'a' }));

      await manager.clear(USER);

      expect(local.pendingCount()).toBe(0);
      expect(clearSpy).not.toHaveBeenCalled();
    });
  });

  describe('borrar por periodo y con Letta apagado (P-11b)', () => {
    const at = (time: string): string => '2026-11-28T' + time + '.000Z';

    async function lettaUp(): Promise<void> {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      await manager.runDrainerOnce();
    }

    async function lettaDown(): Promise<void> {
      vi.spyOn(letta, 'ping').mockResolvedValue(false);
      await manager.runDrainerOnce();
    }

    /** Un `letta.clear` cuya primera llamada no acaba hasta que el test quiere. */
    function slowFirstClear() {
      let finish: () => void = () => undefined;
      const spy = vi
        .spyOn(letta, 'clear')
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        )
        .mockResolvedValue();
      return { spy, finish: () => finish() };
    }

    it('con un periodo borra en local desde ese instante; Letta se vacía y recibe otra vez lo que queda', async () => {
      const clearSpy = vi.spyOn(letta, 'clear').mockResolvedValue();
      const saveSpy = vi.spyOn(letta, 'save').mockResolvedValue();
      await lettaUp();
      await manager.save(makeEntry({ id: 'ayer', timestamp: '2026-11-27T20:00:00.000Z' }));
      await manager.save(makeEntry({ id: 'hoy', timestamp: at('09:00:00') }));
      expect(local.pendingCount()).toBe(0);
      saveSpy.mockClear();

      await manager.clear(USER, { since: at('00:00:00') });

      expect((await manager.getRecent(USER, 10)).map((entry) => entry.id)).toEqual(['ayer']);
      // En Letta no se borra por partes: se vacía entera…
      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(clearSpy).toHaveBeenCalledWith(USER);
      expect(manager.clearPending()).toBe(false);
      // …y lo que queda en local vuelve a estar pendiente y se reenvía.
      expect(local.pendingCount()).toBe(1);
      await manager.runDrainerOnce();
      expect(saveSpy.mock.calls.map((call) => call[0].id)).toEqual(['ayer']);
      expect(local.pendingCount()).toBe(0);
    });

    it('countSince dice cuántos turnos se borrarían, sin borrar', async () => {
      await manager.save(makeEntry({ id: 'ayer', timestamp: '2026-11-27T20:00:00.000Z' }));
      await manager.save(makeEntry({ id: 'hoy', timestamp: at('09:00:00') }));

      expect(manager.countSince(at('00:00:00'))).toBe(1);
      expect(manager.countSince()).toBe(2);
      expect(local.stats().turns).toBe(2);
    });

    it.each([
      'ayer',
      '2026-11-28',
      '2026-11-28T10:00:00',
      '',
      // Fechas que no existen: `Date` las correría al día siguiente.
      '2026-02-30T10:00:00Z',
      '2026-13-01T10:00:00Z',
      '2026-11-28T24:00:00Z',
      '2026-11-28T10:60:00Z',
    ])('«%s» no es un instante con fecha, hora y zona: no borra nada', async (since) => {
      await manager.save(makeEntry({ id: 'a' }));

      await expect(manager.clear(USER, { since })).rejects.toBeInstanceOf(MemoryManagerError);
      expect(() => manager.countSince(since)).toThrow(MemoryManagerError);
      expect(local.stats().turns).toBe(1);
      expect(manager.clearPending()).toBe(false);
    });

    it('acepta la hora con zona distinta de UTC y la compara como instante', async () => {
      await manager.save(makeEntry({ id: 'antes', timestamp: at('04:59:59') }));
      await manager.save(makeEntry({ id: 'despues', timestamp: at('05:00:00') }));

      // Medianoche en UTC-5 son las 05:00 en UTC.
      await manager.clear(USER, { since: '2026-11-28T00:00:00-05:00' });

      expect((await manager.getRecent(USER, 10)).map((entry) => entry.id)).toEqual(['antes']);
    });

    it('con Letta apagado el borrado queda anotado y se aplica al volver, antes de enviar lo nuevo', async () => {
      const order: string[] = [];
      const clearSpy = vi.spyOn(letta, 'clear').mockImplementation(() => {
        order.push('clear');
        return Promise.resolve();
      });
      vi.spyOn(letta, 'save').mockImplementation((entry) => {
        order.push('save:' + entry.id);
        return Promise.resolve();
      });
      await lettaDown();
      await manager.save(makeEntry({ id: 'viejo' }));

      await manager.clear(USER);
      expect(clearSpy).not.toHaveBeenCalled();
      expect(manager.clearPending()).toBe(true);

      // Lo que se dice después del borrado no se pierde.
      await manager.save(makeEntry({ id: 'nuevo' }));
      await lettaUp();

      expect(order).toEqual(['clear', 'save:nuevo']);
      expect(manager.clearPending()).toBe(false);
      expect(local.pendingCount()).toBe(0);
    });

    it('mientras hay un borrado sin aplicar, lo nuevo no se adelanta a Letta', async () => {
      const saveSpy = vi.spyOn(letta, 'save').mockResolvedValue();
      vi.spyOn(letta, 'clear').mockRejectedValueOnce(new Error('se cortó')).mockResolvedValue();
      await lettaUp();

      // Letta contesta, pero vaciarla falla a medias: queda pendiente.
      await manager.clear(USER);
      expect(manager.clearPending()).toBe(true);

      // Si este turno se enviara ya, el reintento se lo llevaría de Letta y
      // en local constaría como enviado.
      await manager.save(makeEntry({ id: 'nuevo' }));
      expect(saveSpy).not.toHaveBeenCalled();
      expect(local.pendingCount()).toBe(1);

      await manager.runDrainerOnce();
      expect(manager.clearPending()).toBe(false);
      expect(saveSpy).toHaveBeenCalledTimes(1);
    });

    it('si vaciar Letta sigue fallando, no se envía nada y se reintenta', async () => {
      const saveSpy = vi.spyOn(letta, 'save').mockResolvedValue();
      const clearSpy = vi.spyOn(letta, 'clear').mockRejectedValue(new Error('sigue caído'));
      await lettaUp();
      await manager.clear(USER);
      await manager.save(makeEntry({ id: 'nuevo' }));

      await manager.runDrainerOnce();

      expect(clearSpy).toHaveBeenCalledTimes(2);
      expect(saveSpy).not.toHaveBeenCalled();
      expect(manager.clearPending()).toBe(true);
    });

    it('un segundo borrado mientras se aplica el primero no se pierde: Letta se vacía otra vez', async () => {
      const { spy, finish } = slowFirstClear();
      vi.spyOn(letta, 'save').mockResolvedValue();
      await lettaUp();
      await manager.save(makeEntry({ id: 'ayer', timestamp: '2026-11-27T20:00:00.000Z' }));
      await manager.save(makeEntry({ id: 'hoy', timestamp: at('09:00:00') }));

      const first = manager.clear(USER, { since: at('00:00:00') });
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledTimes(1);
      });
      // Mientras Letta se vacía por el primero, el dueño pide borrar todo.
      const second = manager.clear(USER);
      finish();
      await Promise.all([first, second]);

      // Letta se vacía otra vez por el segundo, y no queda marca.
      expect(spy).toHaveBeenCalledTimes(2);
      expect(manager.clearPending()).toBe(false);
      expect(local.stats().turns).toBe(0);
    });

    it('un borrado que llega mientras el drainer aplica otro tampoco se pierde', async () => {
      const { spy, finish } = slowFirstClear();
      const saveSpy = vi.spyOn(letta, 'save').mockResolvedValue();
      await lettaDown();
      await manager.save(makeEntry({ id: 'ayer', timestamp: '2026-11-27T20:00:00.000Z' }));
      await manager.save(makeEntry({ id: 'hoy', timestamp: at('09:00:00') }));
      await manager.clear(USER, { since: at('00:00:00') });
      vi.spyOn(letta, 'ping').mockResolvedValue(true);

      const draining = manager.runDrainerOnce();
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledTimes(1);
      });
      const second = manager.clear(USER);
      finish();
      await Promise.all([draining, second]);

      expect(spy).toHaveBeenCalledTimes(2);
      expect(manager.clearPending()).toBe(false);
      // «ayer» se borró en el segundo: no puede haberse enviado después.
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it('dos borrados con Letta apagado se aplican de una vez', async () => {
      const clearSpy = vi.spyOn(letta, 'clear').mockResolvedValue();
      await lettaDown();
      await manager.clear(USER, { since: at('10:00:00') });
      await manager.clear(USER, { since: at('08:00:00') });

      await lettaUp();

      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(manager.clearPending()).toBe(false);
    });

    it('un turno que iba camino de Letta llega antes de que se vacíe: no se queda allí', async () => {
      const order: string[] = [];
      let arrive: () => void = () => undefined;
      vi.spyOn(letta, 'save').mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            arrive = () => {
              order.push('llega');
              resolve();
            };
          }),
      );
      vi.spyOn(letta, 'clear').mockImplementation(() => {
        order.push('vacía');
        return Promise.resolve();
      });
      await lettaUp();

      const saving = manager.save(makeEntry({ id: 'en-camino' }));
      const clearing = manager.clear(USER);
      await Promise.resolve();
      expect(order).toEqual([]);

      arrive();
      await Promise.all([saving, clearing]);

      expect(order).toEqual(['llega', 'vacía']);
      expect(local.stats().turns).toBe(0);
    });

    it('un borrado pedido a mitad de un drenado lo corta: lo que quedaba por enviar ya no existe', async () => {
      const sent: string[] = [];
      let release: () => void = () => undefined;
      vi.spyOn(letta, 'clear').mockResolvedValue();
      await lettaDown();
      await manager.save(makeEntry({ id: 'a', timestamp: at('08:00:00') }));
      await manager.save(makeEntry({ id: 'b', timestamp: at('09:00:00') }));
      vi.spyOn(letta, 'save').mockImplementation((entry) => {
        sent.push(entry.id);
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      });
      vi.spyOn(letta, 'ping').mockResolvedValue(true);

      const draining = manager.runDrainerOnce();
      await vi.waitFor(() => {
        expect(sent).toEqual(['a']);
      });
      const clearing = manager.clear(USER);
      release();
      await Promise.all([draining, clearing]);

      expect(sent).toEqual(['a']);
      expect(manager.clearPending()).toBe(false);
    });

    it('el borrado pendiente sobrevive a un reinicio', async () => {
      await lettaDown();
      await manager.clear(USER);

      const restarted = new MemoryManager(BASE_CONFIG, makeDeps(), { local, letta });

      expect(restarted.clearPending()).toBe(true);
    });

    it('una marca que no se entiende cuenta como borrado pendiente: vaciar y reenviar no pierde nada', async () => {
      const clearSpy = vi.spyOn(letta, 'clear').mockResolvedValue();
      vi.spyOn(letta, 'save').mockResolvedValue();
      local.setMeta('pending_clear', '{a medias');

      expect(manager.clearPending()).toBe(true);
      await lettaUp();

      expect(clearSpy).toHaveBeenCalledTimes(1);
      expect(manager.clearPending()).toBe(false);
    });

    it('parar a mitad de un borrado no lanza ni toca la base cerrada', async () => {
      const { spy, finish } = slowFirstClear();
      const markSpy = vi.spyOn(local, 'markAllUnsynced');
      await lettaUp();

      const clearing = manager.clear(USER);
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledTimes(1);
      });
      await manager.stop();
      finish();

      await expect(clearing).resolves.toBeUndefined();
      expect(markSpy).not.toHaveBeenCalled();
    });

    it('el drainer tampoco vacía Letta mientras un turno sigue de camino', async () => {
      const order: string[] = [];
      let arrive: () => void = () => undefined;
      vi.spyOn(letta, 'save').mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            arrive = () => {
              order.push('llega');
              resolve();
            };
          }),
      );
      vi.spyOn(letta, 'clear').mockImplementation(() => {
        order.push('vacía');
        return Promise.resolve();
      });
      await lettaUp();

      const saving = manager.save(makeEntry({ id: 'en-camino' }));
      // El borrado espera a ese envío… y mientras tanto salta el drainer.
      const clearing = manager.clear(USER);
      const draining = manager.runDrainerOnce();
      await new Promise((resolve) => setImmediate(resolve));
      // Si el drainer vaciara Letta ya, el turno llegaría después y se
      // quedaría allí, borrado en local.
      expect(order).toEqual([]);

      arrive();
      await Promise.all([saving, clearing, draining]);

      expect(order).toEqual(['llega', 'vacía']);
    });

    it('clearLocal borra en local al momento, dice cuántos turnos y deja a Letta poniéndose al día', async () => {
      const { spy, finish } = slowFirstClear();
      vi.spyOn(letta, 'save').mockResolvedValue();
      await lettaUp();
      await manager.save(makeEntry({ id: 'a' }));
      await manager.save(makeEntry({ id: 'b' }));

      const { deleted, applied } = manager.clearLocal();

      // Sin esperar a nada: quien lo pide ya puede decir que se borró.
      expect(deleted).toBe(2);
      expect(local.stats().turns).toBe(0);
      expect(manager.clearPending()).toBe(true);

      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledTimes(1);
      });
      finish();
      await applied;
      expect(manager.clearPending()).toBe(false);
    });

    it('clearLocal con una fecha que no vale lanza al momento y no borra nada', async () => {
      await manager.save(makeEntry({ id: 'a' }));

      expect(() => manager.clearLocal({ since: 'ayer' })).toThrow(MemoryManagerError);
      expect(local.stats().turns).toBe(1);
    });
  });

  describe('drainer', () => {
    it('drena entradas pendientes cuando Letta vuelve arriba', async () => {
      // Fase 1: Letta down, acumulamos turnos.
      vi.spyOn(letta, 'ping').mockResolvedValueOnce(false);
      vi.spyOn(letta, 'save').mockResolvedValue();
      await manager.runDrainerOnce();
      await manager.save(makeEntry({ id: 't1', timestamp: '2026-05-29T12:00:00.000Z' }));
      await manager.save(makeEntry({ id: 't2', timestamp: '2026-05-29T12:01:00.000Z' }));
      await manager.save(makeEntry({ id: 't3', timestamp: '2026-05-29T12:02:00.000Z' }));
      expect(local.pendingCount()).toBe(3);

      // Fase 2: Letta vuelve. Drenamos.
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      await manager.runDrainerOnce();

      expect(local.pendingCount()).toBe(0);
    });

    it('drena en orden cronológico (más antiguo primero)', async () => {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      const saveSpy = vi.spyOn(letta, 'save').mockResolvedValue();
      await manager.runDrainerOnce();

      // Guardamos en orden NO-cronológico — el WAL los ordena por timestamp.
      // Hacemos save manualmente al local porque manager.save haría push inmediato.
      local.save(makeEntry({ id: 'b', timestamp: '2026-05-29T12:01:00.000Z' }));
      local.save(makeEntry({ id: 'a', timestamp: '2026-05-29T12:00:00.000Z' }));
      local.save(makeEntry({ id: 'c', timestamp: '2026-05-29T12:02:00.000Z' }));

      await manager.runDrainerOnce();

      const order = saveSpy.mock.calls.map((c) => c[0].id);
      expect(order).toEqual(['a', 'b', 'c']);
    });

    it('si Letta falla a mitad del batch, corta y reintenta luego', async () => {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      const saveSpy = vi
        .spyOn(letta, 'save')
        .mockResolvedValueOnce(undefined) // t1 OK
        .mockRejectedValueOnce(new Error('boom')) // t2 falla
        .mockResolvedValue(undefined); // resto OK si llega
      await manager.runDrainerOnce();

      local.save(makeEntry({ id: 't1', timestamp: '2026-05-29T12:00:00.000Z' }));
      local.save(makeEntry({ id: 't2', timestamp: '2026-05-29T12:01:00.000Z' }));
      local.save(makeEntry({ id: 't3', timestamp: '2026-05-29T12:02:00.000Z' }));

      await manager.runDrainerOnce();

      // t1 drenó, t2 falló (cortamos), t3 no se intentó.
      expect(saveSpy).toHaveBeenCalledTimes(2);
      expect(local.pendingCount()).toBe(2); // t2 y t3 siguen pendientes
      // El batch se cortó pero Letta sigue "up": lo decide el ping.
      expect(manager.isLettaUp()).toBe(true);
    });
  });

  describe('provisión del agente (ADR 0018)', () => {
    function makeManager(localDb: LocalMemory, lettaInst: LettaMemory): MemoryManager {
      return new MemoryManager(
        { ...BASE_CONFIG, letta: { base_url: 'http://localhost:8283', agent_id: '' } },
        makeDeps(),
        { local: localDb, letta: lettaInst },
      );
    }

    it('provisiona y persiste el id cuando agent_id está vacío', async () => {
      const local2 = new LocalMemory({ dbPath: ':memory:' });
      const letta2 = makeLetta({ base_url: 'http://localhost:8283', agent_id: '' });
      vi.spyOn(letta2, 'ping').mockResolvedValue(true);
      const provisionSpy = vi.spyOn(letta2, 'provisionAgent').mockResolvedValue('agent-new');
      const setIdSpy = vi.spyOn(letta2, 'setAgentId');
      const mgr = makeManager(local2, letta2);

      await mgr.runDrainerOnce(); // checkLetta → ensureAgent → provisión

      expect(provisionSpy).toHaveBeenCalledOnce();
      expect(setIdSpy).toHaveBeenCalledWith('agent-new');
      expect(local2.getMeta('letta_agent_id')).toBe('agent-new');
      expect(mgr.isLettaUp()).toBe(true);
      await mgr.stop();
    });

    it('reutiliza el agente persistido si todavía existe', async () => {
      const local2 = new LocalMemory({ dbPath: ':memory:' });
      local2.setMeta('letta_agent_id', 'agent-stored');
      const letta2 = makeLetta({ base_url: 'http://localhost:8283', agent_id: '' });
      vi.spyOn(letta2, 'ping').mockResolvedValue(true);
      vi.spyOn(letta2, 'agentExists').mockResolvedValue(true);
      const provisionSpy = vi.spyOn(letta2, 'provisionAgent');
      const setIdSpy = vi.spyOn(letta2, 'setAgentId');
      const mgr = makeManager(local2, letta2);

      await mgr.runDrainerOnce();

      expect(provisionSpy).not.toHaveBeenCalled();
      expect(setIdSpy).toHaveBeenCalledWith('agent-stored');
      await mgr.stop();
    });

    it('re-provisiona si el agente persistido ya no existe', async () => {
      const local2 = new LocalMemory({ dbPath: ':memory:' });
      local2.setMeta('letta_agent_id', 'agent-gone');
      const letta2 = makeLetta({ base_url: 'http://localhost:8283', agent_id: '' });
      vi.spyOn(letta2, 'ping').mockResolvedValue(true);
      vi.spyOn(letta2, 'agentExists').mockResolvedValue(false);
      const provisionSpy = vi.spyOn(letta2, 'provisionAgent').mockResolvedValue('agent-fresh');
      const mgr = makeManager(local2, letta2);

      await mgr.runDrainerOnce();

      expect(provisionSpy).toHaveBeenCalledOnce();
      expect(local2.getMeta('letta_agent_id')).toBe('agent-fresh');
      await mgr.stop();
    });

    it('usa agent_id de la config como override sin provisionar', async () => {
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      const provisionSpy = vi.spyOn(letta, 'provisionAgent');
      const setIdSpy = vi.spyOn(letta, 'setAgentId');

      await manager.runDrainerOnce();

      expect(provisionSpy).not.toHaveBeenCalled();
      expect(setIdSpy).toHaveBeenCalledWith('test-agent');
    });
  });

  describe('lifecycle', () => {
    it('start() arranca el drainer y stop() lo para', async () => {
      vi.useFakeTimers();
      vi.spyOn(letta, 'ping').mockResolvedValue(false);

      await manager.start();
      // El timer está activo.
      const beforeStop = vi.getTimerCount();
      expect(beforeStop).toBeGreaterThanOrEqual(1);

      await manager.stop();
      // Timer limpio.
      expect(vi.getTimerCount()).toBeLessThan(beforeStop);

      vi.useRealTimers();
    });

    it('stop() es idempotente', async () => {
      await manager.stop();
      await expect(manager.stop()).resolves.toBeUndefined();
    });

    it('start() tras stop() lanza', async () => {
      await manager.stop();
      await expect(manager.start()).rejects.toThrow(MemoryManagerError);
    });
  });
});

// P-13: el core-host ya no espera a que la memoria termine de arrancar (el
// primer ping a Letta puede tardar), así que puede pararse a mitad.
describe('MemoryManager — parada durante el arranque (P-13)', () => {
  it('si se para mientras espera a Letta, el arranque termina sin fallar y sin dejar el drenado en marcha', async () => {
    vi.useFakeTimers();
    try {
      const local = new LocalMemory({ dbPath: ':memory:' });
      const letta = makeLetta();
      const manager = new MemoryManager(BASE_CONFIG, makeDeps(), { local, letta });
      let answer: (up: boolean) => void = () => undefined;
      vi.spyOn(letta, 'ping').mockReturnValue(
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
      );

      const starting = manager.start();
      await manager.stop();
      answer(false);

      await expect(starting).resolves.toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});

describe('MemoryManager — arranque en segundo plano (revisión de P-13)', () => {
  it('dos arranques a la vez no dejan dos drenados', async () => {
    vi.useFakeTimers();
    try {
      const local = new LocalMemory({ dbPath: ':memory:' });
      const letta = makeLetta();
      const manager = new MemoryManager(BASE_CONFIG, makeDeps(), { local, letta });
      let answer: (up: boolean) => void = () => undefined;
      vi.spyOn(letta, 'ping').mockReturnValue(
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
      );

      const first = manager.start();
      const second = manager.start();
      answer(false);
      await Promise.all([first, second]);

      expect(vi.getTimerCount()).toBe(1);
      await manager.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('si se para mientras se crea el agente de Letta, no escribe en la base ya cerrada', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const local = new LocalMemory({ dbPath: ':memory:' });
      // Sin agente configurado: hay que crearlo.
      const letta = makeLetta({ base_url: 'http://localhost:8283', agent_id: '' });
      const manager = new MemoryManager(
        { ...BASE_CONFIG, letta: { base_url: 'http://localhost:8283', agent_id: '' } },
        makeDeps(),
        { local, letta },
      );
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      let created: (id: string) => void = () => undefined;
      vi.spyOn(letta, 'provisionAgent').mockReturnValue(
        new Promise<string>((resolve) => {
          created = resolve;
        }),
      );

      const starting = manager.start();
      await Promise.resolve();
      await Promise.resolve();
      await manager.stop();
      created('agente-nuevo');

      await expect(starting).resolves.toBeUndefined();
      const warnings = warn.mock.calls.map(([message]) => String(message));
      // Ni un fallo disfrazado de «no se pudo provisionar»…
      expect(warnings.filter((w) => w.includes('no se pudo provisionar'))).toEqual([]);
      // …y queda dicho que el agente se creó y no se pudo guardar.
      expect(warnings.filter((w) => w.includes('agente-nuevo'))).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

// P-11a (R-330): si Letta se cambia por otro, o se restaura vacío, los turnos
// ya enviados no se vuelven a enviar solos. `reindex-memory` los deja
// pendientes y olvida el agente, para que el siguiente arranque los reenvíe.
describe('reindexar Letta desde la memoria local (P-11a)', () => {
  function seeded(): LocalMemory {
    const local = new LocalMemory({ dbPath: ':memory:' });
    for (const id of ['t1', 't2', 't3']) local.save(makeEntry({ id }));
    local.markSynced('t1');
    local.markSynced('t2');
    local.setMeta('letta_agent_id', 'agente-viejo');
    return local;
  }

  it('dice cómo está el envío sin cambiar nada', () => {
    const local = seeded();

    expect(inspectLettaSync(local)).toEqual({ total: 3, pending: 1, agentId: 'agente-viejo' });
    expect(local.pendingCount()).toBe(1);
    local.close();
  });

  it('deja todo pendiente y olvida el agente', () => {
    const local = seeded();

    expect(reindexFromLocal(local)).toEqual({ total: 3, resent: 2, agentId: 'agente-viejo' });
    expect(inspectLettaSync(local)).toEqual({ total: 3, pending: 3, agentId: undefined });
    local.close();
  });

  describe('en el siguiente arranque', () => {
    const ROLES = ['user', 'assistant', 'tool'] as const;
    const AUTO = { base_url: 'http://localhost:8283', agent_id: '' };

    /** Cinco turnos de los tres roles, guardados en desorden y ya enviados. */
    function reindexed(): LocalMemory {
      const local = new LocalMemory({ dbPath: ':memory:' });
      for (const n of [3, 1, 5, 2, 4]) {
        const id = `t${String(n)}`;
        const role = ROLES[n % ROLES.length] ?? 'user';
        local.save(makeEntry({ id, role, timestamp: `2026-11-0${String(n)}T10:00:00.000Z` }));
        local.markSynced(id);
      }
      local.setMeta('letta_agent_id', 'agente-viejo');
      reindexFromLocal(local);
      return local;
    }

    function start(
      local: LocalMemory,
      lettaConfig = AUTO,
    ): { manager: MemoryManager; letta: LettaMemory } {
      const letta = makeLetta(lettaConfig);
      vi.spyOn(letta, 'ping').mockResolvedValue(true);
      const manager = new MemoryManager(
        { ...BASE_CONFIG, letta: lettaConfig, drainer: { interval_ms: 60_000, batch_size: 2 } },
        makeDeps(),
        { local, letta },
      );
      return { manager, letta };
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('se crea un agente nuevo y se reenvían todos los turnos, de todos los roles y por orden', async () => {
      const local = reindexed();
      const { manager, letta } = start(local);
      const provision = vi.spyOn(letta, 'provisionAgent').mockResolvedValue('agente-nuevo');
      const save = vi.spyOn(letta, 'save').mockResolvedValue();

      // Lotes de dos: hacen falta tres pasadas para los cinco turnos.
      await manager.runDrainerOnce();
      expect(local.pendingCount()).toBe(3);
      await manager.runDrainerOnce();
      await manager.runDrainerOnce();

      expect(provision).toHaveBeenCalledOnce();
      expect(local.getMeta('letta_agent_id')).toBe('agente-nuevo');
      expect(save.mock.calls.map(([entry]) => entry.id)).toEqual(['t1', 't2', 't3', 't4', 't5']);
      expect(new Set(save.mock.calls.map(([entry]) => entry.role))).toEqual(new Set(ROLES));
      expect(local.pendingCount()).toBe(0);
      await manager.stop();
    });

    it('si Letta falla a mitad, lo enviado queda marcado y el resto sigue pendiente', async () => {
      const local = reindexed();
      const { manager, letta } = start(local);
      vi.spyOn(letta, 'provisionAgent').mockResolvedValue('agente-nuevo');
      const save = vi
        .spyOn(letta, 'save')
        .mockResolvedValueOnce()
        .mockRejectedValueOnce(new Error('Letta no contesta'))
        .mockResolvedValue();

      await manager.runDrainerOnce();
      expect(local.pendingCount()).toBe(4);

      // Las pasadas siguientes retoman donde se quedó: no se pierde ninguno.
      await manager.runDrainerOnce();
      await manager.runDrainerOnce();
      expect(local.pendingCount()).toBe(0);
      expect(save.mock.calls.map(([entry]) => entry.id)).toEqual([
        't1',
        't2',
        't2',
        't3',
        't4',
        't5',
      ]);
      await manager.stop();
    });

    it('con un agente fijado en la configuración no se crea ninguno: se reenvían a ese', async () => {
      const local = reindexed();
      const { manager, letta } = start(local, {
        base_url: 'http://localhost:8283',
        agent_id: 'agente-fijo',
      });
      const provision = vi.spyOn(letta, 'provisionAgent');
      const setAgent = vi.spyOn(letta, 'setAgentId');
      const save = vi.spyOn(letta, 'save').mockResolvedValue();

      await manager.runDrainerOnce();

      expect(provision).not.toHaveBeenCalled();
      expect(setAgent).toHaveBeenCalledWith('agente-fijo');
      expect(save).toHaveBeenCalledTimes(2);
      expect(local.getMeta('letta_agent_id')).toBeUndefined();
      await manager.stop();
    });
  });
});

describe('reindexar con un borrado sin aplicar (P-11b)', () => {
  it('se niega: el agente que se olvidaría conserva lo que el dueño borró', () => {
    const local = new LocalMemory({ dbPath: ':memory:' });
    local.save(makeEntry({ id: 't1' }));
    local.markSynced('t1');
    local.setMeta('letta_agent_id', 'agente-viejo');
    local.setMeta('pending_clear', '2026-11-28T10:00:00.000Z#1');

    expect(() => reindexFromLocal(local)).toThrow(/borrado sin aplicar/);

    // No ha tocado nada.
    expect(inspectLettaSync(local)).toEqual({ total: 1, pending: 0, agentId: 'agente-viejo' });
    local.close();
  });
});

describe('MemoryManager — el agente de Letta de su almacén (ADR 0037 §6)', () => {
  const AUTO_CONFIG = { ...BASE_CONFIG, letta: { ...BASE_CONFIG.letta, agent_id: '' } };

  it('con un agente fijo en la configuración, es ese', async () => {
    const local = new LocalMemory({ dbPath: ':memory:' });
    local.setMeta('letta_agent_id', 'agente-guardado');
    const manager = new MemoryManager(BASE_CONFIG, makeDeps(), { local, letta: makeLetta() });

    expect(manager.getAgentId()).toBe('test-agent');
    await manager.stop();
  });

  it('sin agente fijo, es el que se guardó al crearlo', async () => {
    const local = new LocalMemory({ dbPath: ':memory:' });
    local.setMeta('letta_agent_id', 'agente-guardado');
    const manager = new MemoryManager(AUTO_CONFIG, makeDeps(), { local, letta: makeLetta() });

    expect(manager.getAgentId()).toBe('agente-guardado');
    await manager.stop();
  });

  it('sin agente fijo ni guardado, todavía no hay ninguno', async () => {
    const local = new LocalMemory({ dbPath: ':memory:' });
    const manager = new MemoryManager(AUTO_CONFIG, makeDeps(), { local, letta: makeLetta() });

    expect(manager.getAgentId()).toBeUndefined();
    await manager.stop();
  });
});
