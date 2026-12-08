/**
 * Tests del LocalMemory (WAL en SQLite).
 *
 * Cada test crea su propia DB `:memory:` para aislamiento total.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  LocalMemory,
  MAX_TOOL_OUTPUT_CHARS,
  MemoryCursorNotFoundError,
  SCHEMA_VERSION,
  normalizeNativeBinding,
} from '../../../../src/modules/memory/local-memory.js';
import { Logger } from '../../../../src/core/logger.js';
import type { MemoryEntry } from '../../../../src/interfaces/IMemoryModule.js';

const USER = 'pipe';

/** Una versión del esquema que este programa todavía no conoce. */
const FUTURE_VERSION = SCHEMA_VERSION + 1;

function makeEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    id: overrides.id ?? 'id-1',
    role: overrides.role ?? 'user',
    text: overrides.text ?? 'hola',
    timestamp: overrides.timestamp ?? '2026-05-29T12:00:00.000Z',
    userId: overrides.userId ?? USER,
    ...(overrides.metadata !== undefined ? { metadata: overrides.metadata } : {}),
  };
}

describe('normalizeNativeBinding', () => {
  it('quita el prefijo verbatim de un path con unidad (\\\\?\\D:\\…)', () => {
    expect(normalizeNativeBinding('\\\\?\\D:\\app\\better_sqlite3.node')).toBe(
      'D:\\app\\better_sqlite3.node',
    );
  });

  it('convierte el prefijo verbatim UNC a su forma normal (\\\\?\\UNC\\…)', () => {
    expect(normalizeNativeBinding('\\\\?\\UNC\\servidor\\share\\lib.node')).toBe(
      '\\\\servidor\\share\\lib.node',
    );
  });

  it('deja intactos los paths normales (sin prefijo)', () => {
    expect(normalizeNativeBinding('D:\\app\\better_sqlite3.node')).toBe(
      'D:\\app\\better_sqlite3.node',
    );
    expect(normalizeNativeBinding('/usr/lib/better_sqlite3.node')).toBe(
      '/usr/lib/better_sqlite3.node',
    );
  });

  it('devuelve undefined para vacío/undefined (equivale a no pasar binding)', () => {
    expect(normalizeNativeBinding(undefined)).toBeUndefined();
    expect(normalizeNativeBinding('')).toBeUndefined();
  });
});

describe('LocalMemory', () => {
  let memory: LocalMemory;

  beforeEach(() => {
    memory = new LocalMemory({ dbPath: ':memory:' });
  });

  afterEach(() => {
    memory.close();
  });

  describe('constructor', () => {
    it('arranca con DB vacía (0 pendientes)', () => {
      expect(memory.pendingCount()).toBe(0);
      expect(memory.getPending()).toEqual([]);
    });

    it('crea el directorio padre si no existe (recursivo)', () => {
      const tmp = mkdtempSync(join(tmpdir(), 'shiro-localmem-'));
      const dbPath = join(tmp, 'sub1', 'sub2', 'memory.db');
      try {
        const fresh = new LocalMemory({ dbPath });
        try {
          expect(existsSync(dbPath)).toBe(true);
          expect(statSync(dbPath).isFile()).toBe(true);
        } finally {
          fresh.close();
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  });

  describe('save', () => {
    it('persiste una entrada y la marca como pendiente', () => {
      memory.save(makeEntry());
      expect(memory.pendingCount()).toBe(1);
      const pending = memory.getPending();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.id).toBe('id-1');
      expect(pending[0]?.text).toBe('hola');
    });

    it('persiste metadata serializándola a JSON y recuperándola igual', () => {
      memory.save(
        makeEntry({
          id: 'with-meta',
          metadata: { emotion: 'divertida', tier: 'local', latencyMs: 740 },
        }),
      );
      const [entry] = memory.getPending();
      expect(entry?.metadata).toEqual({
        emotion: 'divertida',
        tier: 'local',
        latencyMs: 740,
      });
    });

    it('omite metadata si el caller no la pasó', () => {
      memory.save(makeEntry({ id: 'no-meta' }));
      const [entry] = memory.getPending();
      expect(entry?.metadata).toBeUndefined();
    });

    it('persiste el role tal cual (user, assistant y tool)', () => {
      memory.save(makeEntry({ id: 'u', role: 'user', timestamp: '2026-05-29T12:00:00.000Z' }));
      memory.save(makeEntry({ id: 'a', role: 'assistant', timestamp: '2026-05-29T12:00:01.000Z' }));
      memory.save(makeEntry({ id: 't', role: 'tool', timestamp: '2026-05-29T12:00:02.000Z' }));
      const pending = memory.getPending();
      expect(pending.map((e) => e.role)).toEqual(['user', 'assistant', 'tool']);
    });

    it('persiste un turno tool con su metadata estructurada (ADR 0022 §6)', () => {
      memory.save(
        makeEntry({
          id: 'tool-1',
          role: 'tool',
          text: 'Ejecuté fs:read con {"path":"a.txt"}',
          metadata: {
            kind: 'tool',
            toolId: 'fs:read',
            toolName: 'fs_read',
            args: { path: 'a.txt' },
            result: { ok: true, output: 'contenido' },
            approved: null,
          },
        }),
      );
      const [entry] = memory.getPending();
      expect(entry?.role).toBe('tool');
      expect(entry?.metadata).toMatchObject({ kind: 'tool', toolId: 'fs:read', approved: null });
    });

    it('lanza si el id se repite (idempotencia respetada por PRIMARY KEY)', () => {
      memory.save(makeEntry({ id: 'dup' }));
      expect(() => memory.save(makeEntry({ id: 'dup' }))).toThrow();
    });
  });

  describe('getPending', () => {
    it('devuelve las pendientes ordenadas por timestamp ASC', () => {
      memory.save(makeEntry({ id: 'b', timestamp: '2026-05-29T12:01:00.000Z' }));
      memory.save(makeEntry({ id: 'a', timestamp: '2026-05-29T12:00:00.000Z' }));
      memory.save(makeEntry({ id: 'c', timestamp: '2026-05-29T12:02:00.000Z' }));
      expect(memory.getPending().map((e) => e.id)).toEqual(['a', 'b', 'c']);
    });

    it('respeta el limit', () => {
      for (let i = 0; i < 5; i += 1) {
        memory.save(
          makeEntry({
            id: `id-${String(i)}`,
            timestamp: `2026-05-29T12:0${String(i)}:00.000Z`,
          }),
        );
      }
      const batch = memory.getPending(2);
      expect(batch).toHaveLength(2);
      expect(batch.map((e) => e.id)).toEqual(['id-0', 'id-1']);
    });

    it('no devuelve entradas ya sincronizadas', () => {
      memory.save(makeEntry({ id: 'a' }));
      memory.save(makeEntry({ id: 'b', timestamp: '2026-05-29T12:01:00.000Z' }));
      memory.markSynced('a');
      const pending = memory.getPending();
      expect(pending.map((e) => e.id)).toEqual(['b']);
    });
  });

  describe('markSynced', () => {
    it('quita la entrada de las pendientes', () => {
      memory.save(makeEntry({ id: 'x' }));
      expect(memory.pendingCount()).toBe(1);
      memory.markSynced('x');
      expect(memory.pendingCount()).toBe(0);
    });

    it('no hace nada si el id no existe', () => {
      memory.save(makeEntry({ id: 'real' }));
      memory.markSynced('ghost');
      expect(memory.pendingCount()).toBe(1);
    });

    it('acepta un syncedAt explícito (útil para tests determinísticos)', () => {
      memory.save(makeEntry({ id: 'x' }));
      memory.markSynced('x', '2026-05-29T13:00:00.000Z');
      // Marcada → no aparece como pendiente.
      expect(memory.getPending()).toEqual([]);
    });
  });

  describe('clear', () => {
    it('borra solo las entradas del userId indicado', () => {
      memory.save(makeEntry({ id: 'mine-1', userId: 'pipe' }));
      memory.save(makeEntry({ id: 'mine-2', userId: 'pipe' }));
      memory.save(makeEntry({ id: 'other-1', userId: 'otra' }));

      memory.clear('pipe');

      const remaining = memory.getPending();
      expect(remaining).toHaveLength(1);
      expect(remaining[0]?.userId).toBe('otra');
    });

    it('no hace nada si el userId no tiene entradas', () => {
      memory.save(makeEntry({ id: 'one' }));
      memory.clear('nadie');
      expect(memory.pendingCount()).toBe(1);
    });
  });

  describe('borrar por periodo (P-11b)', () => {
    const at = (time: string): string => '2026-11-28T' + time + '.000Z';

    beforeEach(() => {
      memory.save(makeEntry({ id: 'ayer', timestamp: '2026-11-27T23:59:59.999Z' }));
      memory.save(makeEntry({ id: 'hoy-1', timestamp: at('00:00:00'), userId: 'me' }));
      memory.save(makeEntry({ id: 'hoy-2', timestamp: at('10:30:00'), userId: 'default' }));
    });

    it('clearSince borra desde ese instante, incluido, sin mirar de quién es el turno', () => {
      expect(memory.clearSince(at('00:00:00'))).toBe(2);
      expect(memory.getPending().map((entry) => entry.id)).toEqual(['ayer']);
    });

    it('countSince cuenta lo que se borraría, sin borrar', () => {
      expect(memory.countSince(at('00:00:00'))).toBe(2);
      expect(memory.countSince(at('10:30:01'))).toBe(0);
      expect(memory.countSince()).toBe(3);
      expect(memory.stats().turns).toBe(3);
    });

    it('clearAll dice cuántos turnos borró', () => {
      expect(memory.clearAll()).toBe(3);
      expect(memory.clearAll()).toBe(0);
    });

    it('markAllUnsynced deja todo pendiente de enviar y dice cuántos estaban enviados', () => {
      memory.markSynced('ayer');
      memory.markSynced('hoy-1');

      expect(memory.markAllUnsynced()).toBe(2);
      expect(memory.pendingCount()).toBe(3);
      expect(memory.markAllUnsynced()).toBe(0);
    });

    it('deleteMetaIfEquals solo olvida la clave si sigue teniendo ese valor', () => {
      memory.setMeta('clave', 'uno');

      expect(memory.deleteMetaIfEquals('clave', 'otro')).toBe(false);
      expect(memory.getMeta('clave')).toBe('uno');

      expect(memory.deleteMetaIfEquals('clave', 'uno')).toBe(true);
      expect(memory.getMeta('clave')).toBeUndefined();
      expect(memory.deleteMetaIfEquals('clave', 'uno')).toBe(false);
    });

    it('deleteMeta olvida una clave, y no falla si no existe', () => {
      memory.setMeta('clave', 'valor');
      memory.deleteMeta('clave');
      expect(memory.getMeta('clave')).toBeUndefined();
      memory.deleteMeta('clave');
    });
  });

  describe('flujo WAL realista', () => {
    it('captura turnos durante "Letta caído" y los drena cuando vuelve', () => {
      // Simula 3 turnos guardados mientras Letta no responde.
      memory.save(makeEntry({ id: 't1', timestamp: '2026-05-29T12:00:00.000Z' }));
      memory.save(makeEntry({ id: 't2', timestamp: '2026-05-29T12:00:30.000Z' }));
      memory.save(makeEntry({ id: 't3', timestamp: '2026-05-29T12:01:00.000Z' }));
      expect(memory.pendingCount()).toBe(3);

      // Drainer pide un batch.
      const batch = memory.getPending(10);
      expect(batch.map((e) => e.id)).toEqual(['t1', 't2', 't3']);

      // Letta confirma cada uno; el drainer marca.
      for (const entry of batch) {
        memory.markSynced(entry.id);
      }

      expect(memory.pendingCount()).toBe(0);

      // Un turno más posterior queda pendiente solo él.
      memory.save(makeEntry({ id: 't4', timestamp: '2026-05-29T12:02:00.000Z' }));
      expect(memory.getPending().map((e) => e.id)).toEqual(['t4']);
    });
  });

  describe('migración del CHECK de rol (ADR 0022 §6)', () => {
    it('migra una DB con el CHECK viejo (sin tool) y preserva los datos', () => {
      const tmp = mkdtempSync(join(tmpdir(), 'shiro-mig-'));
      const dbPath = join(tmp, 'memory.db');
      try {
        // Crea una DB con el schema PREVIO a ADR 0022 (CHECK solo
        // user/assistant) y una fila existente.
        const old = new Database(dbPath);
        old.exec(`
          CREATE TABLE messages (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
            text TEXT NOT NULL,
            timestamp TEXT NOT NULL,
            metadata TEXT,
            synced_at TEXT
          );
        `);
        old
          .prepare(
            `INSERT INTO messages (id, user_id, role, text, timestamp) VALUES (?, ?, ?, ?, ?)`,
          )
          .run('old-1', USER, 'assistant', 'recuerdo viejo', '2026-05-29T12:00:00.000Z');
        old.close();

        // Al abrir con LocalMemory se migra: ahora admite role 'tool' y la
        // fila vieja sobrevive.
        const migrated = new LocalMemory({ dbPath });
        try {
          expect(() =>
            migrated.save(
              makeEntry({ id: 'tool-1', role: 'tool', timestamp: '2026-05-29T12:01:00.000Z' }),
            ),
          ).not.toThrow();
          const ids = migrated.getPending().map((e) => e.id);
          expect(ids).toContain('old-1');
          expect(ids).toContain('tool-1');
        } finally {
          migrated.close();
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });

    it('reabrir una DB ya migrada es idempotente (no vuelve a migrar)', () => {
      const tmp = mkdtempSync(join(tmpdir(), 'shiro-mig2-'));
      const dbPath = join(tmp, 'memory.db');
      try {
        const first = new LocalMemory({ dbPath });
        first.save(makeEntry({ id: 'tool-1', role: 'tool' }));
        first.close();

        const second = new LocalMemory({ dbPath });
        try {
          expect(second.getPending().map((e) => e.id)).toEqual(['tool-1']);
          expect(() => second.save(makeEntry({ id: 'tool-2', role: 'tool' }))).not.toThrow();
        } finally {
          second.close();
        }
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  });

  describe('meta (clave-valor)', () => {
    it('devuelve undefined para una clave inexistente', () => {
      expect(memory.getMeta('letta_agent_id')).toBeUndefined();
    });

    it('persiste y lee un valor', () => {
      memory.setMeta('letta_agent_id', 'agent-123');
      expect(memory.getMeta('letta_agent_id')).toBe('agent-123');
    });

    it('upsert: setMeta sobre una clave existente la sobreescribe', () => {
      memory.setMeta('letta_agent_id', 'agent-viejo');
      memory.setMeta('letta_agent_id', 'agent-nuevo');
      expect(memory.getMeta('letta_agent_id')).toBe('agent-nuevo');
    });
  });
});

/** Ejecuta `run` con la ruta de una DB en un directorio temporal, que se borra después. */
function withTmpDb(run: (dbPath: string) => void): void {
  const tmp = mkdtempSync(join(tmpdir(), 'shiro esquema ñ-'));
  try {
    run(join(tmp, 'memory.db'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Crea una DB como la dejaba el código anterior a P-10: sin `user_version`. */
function createV0Db(dbPath: string, rows: [id: string, role: string, timestamp: string][]): void {
  const old = new Database(dbPath);
  old.pragma('journal_mode = WAL');
  old.exec(`
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'tool')),
      text TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      metadata TEXT,
      synced_at TEXT
    );
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX idx_messages_pending ON messages(timestamp) WHERE synced_at IS NULL;
    CREATE INDEX idx_messages_user_time ON messages(user_id, timestamp);
  `);
  const insert = old.prepare(
    `INSERT INTO messages (id, user_id, role, text, timestamp) VALUES (?, ?, ?, ?, ?)`,
  );
  for (const [id, role, timestamp] of rows) insert.run(id, USER, role, `texto de ${id}`, timestamp);
  old.prepare(`INSERT INTO meta (key, value) VALUES (?, ?)`).run('letta_agent_id', 'agent-1');
  old.close();
}

describe('LocalMemory — esquema versionado (P-10, R-176)', () => {
  it('una DB nueva nace en la versión actual', () => {
    const memory = new LocalMemory({ dbPath: ':memory:' });
    try {
      expect(SCHEMA_VERSION).toBe(2);
      expect(memory.schemaVersion()).toBe(SCHEMA_VERSION);
    } finally {
      memory.close();
    }
  });

  it('una DB v0 con datos pasa a la versión actual, conserva todo y deja una copia de como estaba', () => {
    withTmpDb((dbPath) => {
      createV0Db(dbPath, [
        ['a', 'user', '2026-05-29T12:00:00.000Z'],
        ['b', 'assistant', '2026-05-29T12:00:05.000Z'],
      ]);

      const memory = new LocalMemory({ dbPath });
      try {
        expect(memory.schemaVersion()).toBe(SCHEMA_VERSION);
        expect(memory.getPending().map((e) => e.id)).toEqual(['a', 'b']);
        expect(memory.getMeta('letta_agent_id')).toBe('agent-1');
      } finally {
        memory.close();
      }

      const backupPath = `${dbPath}.v0.bak`;
      expect(existsSync(backupPath)).toBe(true);
      const backup = new Database(backupPath, { readonly: true });
      try {
        expect(backup.pragma('user_version', { simple: true })).toBe(0);
        expect(backup.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 2 });
      } finally {
        backup.close();
      }
    });
  });

  it('reabrir una DB ya en la versión actual no migra ni vuelve a copiar', () => {
    withTmpDb((dbPath) => {
      const first = new LocalMemory({ dbPath });
      first.save(makeEntry({ id: 'x' }));
      first.close();
      // Nació en la versión actual: no había nada anterior que copiar.
      expect(existsSync(`${dbPath}.v0.bak`)).toBe(false);

      const second = new LocalMemory({ dbPath });
      try {
        expect(second.schemaVersion()).toBe(SCHEMA_VERSION);
        expect(second.getPending().map((e) => e.id)).toEqual(['x']);
      } finally {
        second.close();
      }
      expect(existsSync(`${dbPath}.v0.bak`)).toBe(false);
    });
  });

  it('una DB v0 sin turnos se versiona sin dejar copia: no hay nada que perder', () => {
    withTmpDb((dbPath) => {
      createV0Db(dbPath, []);
      const memory = new LocalMemory({ dbPath });
      try {
        expect(memory.schemaVersion()).toBe(SCHEMA_VERSION);
        expect(memory.getMeta('letta_agent_id')).toBe('agent-1');
      } finally {
        memory.close();
      }
      expect(existsSync(`${dbPath}.v0.bak`)).toBe(false);
    });
  });

  it('una copia anterior no se pisa', () => {
    withTmpDb((dbPath) => {
      createV0Db(dbPath, [['a', 'user', '2026-05-29T12:00:00.000Z']]);
      const marker = new Database(`${dbPath}.v0.bak`);
      marker.exec('CREATE TABLE marca (x INTEGER)');
      marker.close();

      new LocalMemory({ dbPath }).close();

      const backup = new Database(`${dbPath}.v0.bak`, { readonly: true });
      try {
        const tables = backup
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
          .all() as { name: string }[];
        expect(tables.map((t) => t.name)).toEqual(['marca']);
      } finally {
        backup.close();
      }
    });
  });

  it('una DB de una versión posterior no se abre: lo dice en vez de tocarla', () => {
    withTmpDb((dbPath) => {
      const future = new Database(dbPath);
      future.pragma(`user_version = ${String(FUTURE_VERSION)}`);
      future.close();

      expect(() => new LocalMemory({ dbPath })).toThrow(`versión ${String(FUTURE_VERSION)}`);

      const untouched = new Database(dbPath, { readonly: true });
      try {
        expect(untouched.pragma('user_version', { simple: true })).toBe(FUTURE_VERSION);
      } finally {
        untouched.close();
      }
    });
  });
});

describe('LocalMemory — historial reciente (P-10, R-072)', () => {
  let memory: LocalMemory;

  beforeEach(() => {
    memory = new LocalMemory({ dbPath: ':memory:' });
    for (let i = 1; i <= 5; i += 1) {
      memory.save(
        makeEntry({
          id: `m${String(i)}`,
          role: i % 2 === 1 ? 'user' : 'assistant',
          text: `mensaje ${String(i)}`,
          timestamp: `2026-05-29T12:00:0${String(i)}.000Z`,
        }),
      );
    }
    memory.save(
      makeEntry({ id: 'otro', userId: 'otra-persona', timestamp: '2026-05-29T12:00:09.000Z' }),
    );
  });

  afterEach(() => {
    memory.close();
  });

  it('devuelve los últimos N del usuario, del más antiguo al más reciente', () => {
    expect(memory.getRecent(USER, 3).map((e) => e.id)).toEqual(['m3', 'm4', 'm5']);
    expect(memory.getRecent(USER, 3)[0]?.text).toBe('mensaje 3');
  });

  it('da igual que estén sincronizados o pendientes', () => {
    memory.markSynced('m4');
    memory.markSynced('m5');
    expect(memory.getRecent(USER, 3).map((e) => e.id)).toEqual(['m3', 'm4', 'm5']);
  });

  it('excluye la entrada que se le indica sin gastar su hueco', () => {
    expect(memory.getRecent(USER, 3, { excludeId: 'm5' }).map((e) => e.id)).toEqual([
      'm2',
      'm3',
      'm4',
    ]);
  });

  it('no mezcla usuarios', () => {
    expect(memory.getRecent(USER, 50).map((e) => e.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(memory.getRecent('otra-persona', 50).map((e) => e.id)).toEqual(['otro']);
  });

  it('con límite 0, o sin turnos, no devuelve nada', () => {
    expect(memory.getRecent(USER, 0)).toEqual([]);
    expect(memory.getRecent('nadie', 5)).toEqual([]);
  });

  it('a igual marca de tiempo, manda el orden en que se guardaron', () => {
    memory.save(makeEntry({ id: 'z2', timestamp: '2026-05-29T12:00:08.000Z' }));
    memory.save(makeEntry({ id: 'z1', timestamp: '2026-05-29T12:00:08.000Z' }));
    expect(memory.getRecent(USER, 2).map((e) => e.id)).toEqual(['z2', 'z1']);
  });

  it('un límite que no es un entero positivo no devuelve nada, y no lanza', () => {
    for (const limit of [2.5, Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(memory.getRecent(USER, limit)).toEqual([]);
      expect(memory.getRecentAnyUser(limit)).toEqual([]);
    }
  });

  it('sin separar por usuario, devuelve los últimos de toda la conversación', () => {
    expect(memory.getRecentAnyUser(3).map((e) => e.id)).toEqual(['m4', 'm5', 'otro']);
    expect(memory.getRecentAnyUser(2, { excludeId: 'otro' }).map((e) => e.id)).toEqual([
      'm4',
      'm5',
    ]);
  });
});

describe('LocalMemory — salida de herramientas acotada (P-10, R-175)', () => {
  let memory: LocalMemory;

  beforeEach(() => {
    memory = new LocalMemory({ dbPath: ':memory:' });
  });

  afterEach(() => {
    memory.close();
  });

  function toolEntry(output: string): MemoryEntry {
    return makeEntry({
      id: 'tool-1',
      role: 'tool',
      text: 'Ejecuté fs:read',
      metadata: {
        kind: 'tool',
        toolId: 'fs:read',
        toolName: 'fs_read',
        args: { path: 'notas.txt' },
        result: { ok: true, output },
        approved: null,
      },
    });
  }

  function storedOutput(): string {
    const [stored] = memory.getPending();
    return (stored?.metadata as { result: { output: string } }).result.output;
  }

  it('recorta la salida larga de un turno tool y dice cuánto quitó', () => {
    const output = `inicio${'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 500)}`;
    memory.save(toolEntry(output));

    const stored = storedOutput();
    expect(stored.length).toBeLessThan(output.length);
    expect(stored.startsWith('inicio')).toBe(true);
    expect(stored).toMatch(/recortado: faltan 506 caracteres/);
  });

  it('una salida que cabe se guarda entera', () => {
    const output = 'y'.repeat(MAX_TOOL_OUTPUT_CHARS);
    memory.save(toolEntry(output));
    expect(storedOutput()).toBe(output);
  });

  it('el resto de la metadata no se toca, ni el objeto que se le pasó', () => {
    const output = 'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 10);
    const entry = toolEntry(output);
    memory.save(entry);

    const [stored] = memory.getPending();
    expect(stored?.metadata).toMatchObject({
      kind: 'tool',
      toolId: 'fs:read',
      args: { path: 'notas.txt' },
      approved: null,
    });
    expect((entry.metadata as { result: { output: string } }).result.output).toBe(output);
  });

  it('solo recorta turnos tool: la metadata de los demás se guarda como venga', () => {
    const long = 'x'.repeat(MAX_TOOL_OUTPUT_CHARS + 10);
    memory.save(makeEntry({ id: 'u', metadata: { result: { ok: true, output: long } } }));
    expect(storedOutput()).toBe(long);
  });
});

describe('LocalMemory — la copia previa a la migración (revisión de P-10)', () => {
  const ROW: [string, string, string] = ['a', 'user', '2026-05-29T12:00:00.000Z'];

  function countTurns(path: string): number {
    const db = new Database(path, { readonly: true });
    try {
      return (db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n;
    } finally {
      db.close();
    }
  }

  function pragmaOf(path: string, name: string): unknown {
    const db = new Database(path, { readonly: true });
    try {
      return db.pragma(name, { simple: true });
    } finally {
      db.close();
    }
  }

  it('si la copia no se puede hacer, no migra ni deja una copia a medias; al poder, la hace', () => {
    withTmpDb((dbPath) => {
      createV0Db(dbPath, [ROW]);
      // Un directorio donde iría la copia en curso: la copia falla.
      mkdirSync(`${dbPath}.v0.bak.tmp`);

      expect(() => new LocalMemory({ dbPath })).toThrow(/no se ha migrado/);
      expect(pragmaOf(dbPath, 'user_version')).toBe(0);
      expect(existsSync(`${dbPath}.v0.bak`)).toBe(false);

      rmSync(`${dbPath}.v0.bak.tmp`, { recursive: true, force: true });
      new LocalMemory({ dbPath }).close();

      expect(pragmaOf(dbPath, 'user_version')).toBe(SCHEMA_VERSION);
      expect(countTurns(`${dbPath}.v0.bak`)).toBe(1);
    });
  });

  it('una copia en curso que quedó de un arranque cortado no se toma por buena', () => {
    withTmpDb((dbPath) => {
      createV0Db(dbPath, [ROW]);
      writeFileSync(`${dbPath}.v0.bak.tmp`, 'a medias');

      new LocalMemory({ dbPath }).close();

      expect(existsSync(`${dbPath}.v0.bak.tmp`)).toBe(false);
      expect(countTurns(`${dbPath}.v0.bak`)).toBe(1);
    });
  });

  it('una base anterior al rol tool también deja su copia antes de reconstruir la tabla', () => {
    withTmpDb((dbPath) => {
      const old = new Database(dbPath);
      old.exec(`
        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
          text TEXT NOT NULL,
          timestamp TEXT NOT NULL,
          metadata TEXT,
          synced_at TEXT
        );
      `);
      old
        .prepare(`INSERT INTO messages (id, user_id, role, text, timestamp) VALUES (?, ?, ?, ?, ?)`)
        .run('viejo', USER, 'assistant', 'recuerdo viejo', '2026-05-29T12:00:00.000Z');
      old.close();

      const memory = new LocalMemory({ dbPath });
      try {
        expect(memory.schemaVersion()).toBe(SCHEMA_VERSION);
        expect(memory.getRecent(USER, 5).map((e) => e.id)).toEqual(['viejo']);
        expect(() =>
          memory.save(makeEntry({ id: 't', role: 'tool', timestamp: '2026-05-29T12:01:00.000Z' })),
        ).not.toThrow();
      } finally {
        memory.close();
      }
      expect(countTurns(`${dbPath}.v0.bak`)).toBe(1);
    });
  });

  it('una base de una versión posterior no cambia ni de modo de diario', () => {
    withTmpDb((dbPath) => {
      const future = new Database(dbPath);
      future.exec('CREATE TABLE cosa (x INTEGER)');
      future.pragma(`user_version = ${String(FUTURE_VERSION)}`);
      future.close();
      expect(pragmaOf(dbPath, 'journal_mode')).toBe('delete');

      expect(() => new LocalMemory({ dbPath })).toThrow(`versión ${String(FUTURE_VERSION)}`);

      expect(pragmaOf(dbPath, 'journal_mode')).toBe('delete');
      expect(pragmaOf(dbPath, 'user_version')).toBe(FUTURE_VERSION);
    });
  });
});

// P-11a: para volver a llenar Letta desde la memoria local, todos los turnos
// vuelven a quedar pendientes y se olvida el agente anotado.
describe('LocalMemory — reiniciar el envío (P-11a)', () => {
  it('deja todos los turnos pendientes y olvida la clave, de una vez', () => {
    const memory = new LocalMemory({ dbPath: ':memory:' });
    for (const id of ['a', 'b', 'c']) memory.save(makeEntry({ id }));
    memory.markSynced('a');
    memory.markSynced('b');
    memory.setMeta('letta_agent_id', 'agente-viejo');
    memory.setMeta('otra', 'se queda');

    expect(memory.resetSync('letta_agent_id')).toEqual({ turns: 2, previous: 'agente-viejo' });

    expect(memory.pendingCount()).toBe(3);
    expect(memory.getMeta('letta_agent_id')).toBeUndefined();
    expect(memory.getMeta('otra')).toBe('se queda');
    // Los turnos siguen ahí: solo cambia si se han enviado.
    expect(memory.stats().turns).toBe(3);
    memory.close();
  });

  it('repetirlo no cambia nada', () => {
    const memory = new LocalMemory({ dbPath: ':memory:' });
    memory.save(makeEntry({ id: 'a' }));
    memory.resetSync('letta_agent_id');

    expect(memory.resetSync('letta_agent_id')).toEqual({ turns: 0, previous: undefined });
    memory.close();
  });
});

describe('vaciar la memoria borra también apuntes', () => {
  const today = '2026-05-29';
  const before = `${today}T11:59:59.999Z`;
  const since = `${today}T12:00:00.000Z`;
  const after = `${today}T12:00:00.001Z`;
  const now = new Date(`${today}T13:00:00.000Z`);
  const topic = { op: 'open', kind: 'topic', text: 'Un tema' } as const;
  const markerKey = 'notes_review_marker';
  let memory: LocalMemory;

  beforeEach(() => {
    memory = new LocalMemory({ dbPath: ':memory:' });
    memory.save(makeEntry({ id: 'antiguo', timestamp: before }));
    memory.save(makeEntry({ id: 'reciente', timestamp: since }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
    memory.close();
  });

  it('borra todos los apuntes, reinicia el marcador y devuelve solo el recuento de turnos', () => {
    const { opened } = memory.notes.apply([topic, topic, topic], { today, now: new Date(before) });
    memory.notes.apply([{ op: 'close', id: opened[0]?.id, state: 'closed' }], { today, now });
    memory.notes.setReviewMarker({ since: before });

    expect(memory.clearAll()).toBe(2);
    expect(memory.getPending()).toEqual([]);
    expect(memory.notes.open()).toEqual([]);
    for (const note of opened) expect(memory.notes.get(note.id)).toBeUndefined();
    expect(memory.notes.reviewMarker()).toStrictEqual({ since: now.toISOString() });
  });

  it('borra enteros los apuntes creados o cambiados desde el límite, incluido', () => {
    const [untouched, changed, expired] = memory.notes.apply(
      [topic, topic, { op: 'open', kind: 'date', text: 'Una fecha', dueOn: today }],
      { today, now: new Date(before) },
    ).opened;
    const [createdAtLimit] = memory.notes.apply([topic], { today, now: new Date(since) }).opened;
    const [createdLater] = memory.notes.apply([topic], { today, now: new Date(after) }).opened;
    memory.notes.apply([{ op: 'update', id: changed?.id, text: 'Un tema cambiado' }], {
      today,
      now: new Date(since),
    });
    memory.notes.sweep({ today: '2026-06-01' });

    expect(memory.clearSince(since)).toBe(1);
    expect(memory.getPending().map(({ id }) => id)).toEqual(['antiguo']);
    expect(memory.notes.open()).toStrictEqual([untouched]);
    expect(memory.notes.get(expired?.id ?? '')).toStrictEqual({ ...expired, state: 'closed' });
    expect(memory.notes.get(changed?.id ?? '')).toBeUndefined();
    expect(memory.notes.get(createdAtLimit?.id ?? '')).toBeUndefined();
    expect(memory.notes.get(createdLater?.id ?? '')).toBeUndefined();
  });

  it('reinicia el marcador si se borró su entrada', () => {
    memory.notes.setReviewMarker({ since: before, afterId: 'reciente' });
    memory.clearSince(since);
    expect(memory.notes.reviewMarker()).toStrictEqual({ since: now.toISOString() });
  });

  it('conserva el marcador si su entrada sigue ahí o si carece de entrada', () => {
    for (const marker of [{ since: before, afterId: 'antiguo' }, { since: before }]) {
      memory.notes.setReviewMarker(marker);
      memory.clearSince(since);
      expect(memory.notes.reviewMarker()).toStrictEqual(marker);
    }
  });

  it.each(['clearAll', 'clearSince'] as const)('no crea el marcador al ejecutar %s', (method) => {
    if (method === 'clearAll') memory.clearAll();
    else memory.clearSince(since);
    expect(memory.getMeta(markerKey)).toBeUndefined();
  });

  it('revierte el borrado de turnos, apuntes y marcador si falla el vaciado', () => {
    const { opened } = memory.notes.apply([topic], { today, now });
    const marker = { since: before, afterId: 'reciente' };
    memory.notes.setReviewMarker(marker);
    const { notes } = memory;
    const clearSince = notes.clearSince.bind(notes);
    const spy = vi.spyOn(notes, 'clearSince').mockImplementation((start, time) => {
      clearSince(start, time);
      throw new Error('fallo de prueba');
    });

    try {
      expect(() => memory.clearSince(since)).toThrow('fallo de prueba');
      expect(memory.getPending().map(({ id }) => id)).toEqual(['antiguo', 'reciente']);
      expect(notes.open()).toStrictEqual(opened);
      expect(notes.reviewMarker()).toStrictEqual(marker);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('LocalMemory — vaciar el diario con otro lector (P-11b)', () => {
  it('si otra conexión está leyendo y el diario no se puede vaciar, lo avisa y borra igual', () => {
    const dir = mkdtempSync(join(tmpdir(), 'shiro-diario-'));
    const dbPath = join(dir, 'memory.db');
    // En el prototipo: la memoria usa un logger hijo del que se le pasa.
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const memory = new LocalMemory({ dbPath, logger: new Logger('error', { module: 'test' }) });
    // Otro proceso con una lectura abierta, como la copia de seguridad.
    const reader = new Database(dbPath, { readonly: true });
    try {
      memory.save(makeEntry({ id: 'x' }));
      reader.exec('BEGIN');
      reader.prepare('SELECT COUNT(*) FROM messages').get();
      memory.save(makeEntry({ id: 'y' }));

      expect(memory.clearAll()).toBe(2);

      expect(memory.stats().turns).toBe(0);
      expect(warn.mock.calls.map((call) => String(call[0])).join(' ')).toMatch(/diario/);
    } finally {
      warn.mockRestore();
      reader.exec('ROLLBACK');
      reader.close();
      memory.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('LocalMemory — lo borrado no se queda en el archivo (P-11b)', () => {
  const SECRET = 'ZZ-TEXTO-QUE-EL-DUENO-BORRA-ZZ';

  function bytesOnDisk(dbPath: string): string {
    return [dbPath, dbPath + '-wal']
      .filter((path) => existsSync(path))
      .map((path) => readFileSync(path).toString('latin1'))
      .join('');
  }

  it.each(['clearAll', 'clearSince'] as const)(
    'tras %s, el texto ya no está en memory.db ni en su -wal',
    (how) => {
      const dir = mkdtempSync(join(tmpdir(), 'shiro-borrado-'));
      const dbPath = join(dir, 'memory.db');
      const memory = new LocalMemory({ dbPath });
      try {
        memory.save(makeEntry({ id: 'x', text: SECRET, timestamp: '2026-11-28T10:00:00.000Z' }));
        memory.save(makeEntry({ id: 'queda', timestamp: '2026-11-27T10:00:00.000Z' }));
        // Antes de borrar sí está: si no, el test no probaría nada.
        expect(bytesOnDisk(dbPath)).toContain(SECRET);

        if (how === 'clearAll') memory.clearAll();
        else memory.clearSince('2026-11-28T00:00:00.000Z');

        expect(bytesOnDisk(dbPath)).not.toContain(SECRET);
      } finally {
        memory.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// ME-1 (ADR 0037 §2): la versión 2 del esquema añade la tabla de apuntes.
// Aquí solo se comprueba la tabla y su migración; quién la usa llega con ME-2.
describe('LocalMemory — esquema 2: la tabla de apuntes (ME-1, ADR 0037 §2)', () => {
  const NOTE_COLUMNS = [
    'id',
    'kind',
    'text',
    'state',
    'due_on',
    'yearly',
    'importance',
    'source_ids',
    'created_at',
    'updated_at',
    'raised_at',
    'raise_count',
  ];

  /** Crea una DB como la dejaba la versión 1: sin tabla de apuntes. */
  function createV1Db(dbPath: string, rows: [id: string, role: string, timestamp: string][]): void {
    createV0Db(dbPath, rows);
    const old = new Database(dbPath);
    old.exec('CREATE INDEX idx_messages_time ON messages(timestamp)');
    old.pragma('user_version = 1');
    old.close();
  }

  function tablesOf(path: string): string[] {
    const db = new Database(path, { readonly: true });
    try {
      const rows = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)
        .all() as { name: string }[];
      return rows.map((r) => r.name);
    } finally {
      db.close();
    }
  }

  /** Abre la base con el esquema al día y deja escribir en ella a mano. */
  function withMigratedDb(run: (raw: Database.Database, dbPath: string) => void): void {
    withTmpDb((dbPath) => {
      new LocalMemory({ dbPath }).close();
      const raw = new Database(dbPath);
      try {
        run(raw, dbPath);
      } finally {
        raw.close();
      }
    });
  }

  const INSERT_NOTE = `INSERT INTO notes (id, kind, text, due_on, yearly, created_at, updated_at)
     VALUES (@id, @kind, @text, @due_on, @yearly, @at, @at)`;
  const AT = '2026-12-07T10:00:00.000Z';

  function note(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'n1',
      kind: 'topic',
      text: 'un tema',
      due_on: null,
      yearly: 0,
      at: AT,
      ...overrides,
    };
  }

  it('una DB nueva trae la tabla de apuntes, vacía y con sus columnas', () => {
    withMigratedDb((raw) => {
      const columns = raw.prepare(`SELECT name FROM pragma_table_info('notes')`).all() as {
        name: string;
      }[];
      expect(columns.map((c) => c.name)).toEqual(NOTE_COLUMNS);
      expect(raw.prepare('SELECT COUNT(*) AS n FROM notes').get()).toEqual({ n: 0 });
    });
  });

  it('un apunte nace abierto, de importancia normal y sin haberse sacado', () => {
    withMigratedDb((raw) => {
      raw.prepare(INSERT_NOTE).run(note());
      expect(
        raw
          .prepare('SELECT state, importance, source_ids, raised_at, raise_count FROM notes')
          .get(),
      ).toEqual({
        state: 'open',
        importance: 'normal',
        source_ids: '[]',
        raised_at: null,
        raise_count: 0,
      });
    });
  });

  it('admite una fecha con su día, también anual', () => {
    withMigratedDb((raw) => {
      const insert = raw.prepare(INSERT_NOTE);
      insert.run(note({ id: 'f1', kind: 'date', text: 'un examen', due_on: '2026-12-11' }));
      insert.run(
        note({ id: 'f2', kind: 'date', text: 'un cumpleaños', due_on: '2027-03-02', yearly: 1 }),
      );
      insert.run(note({ id: 't1', text: 'no antes del lunes', due_on: '2026-12-14' }));
      expect(raw.prepare('SELECT COUNT(*) AS n FROM notes').get()).toEqual({ n: 3 });
    });
  });

  it('rechaza lo que el ADR no admite', () => {
    withMigratedDb((raw) => {
      const insert = raw.prepare(INSERT_NOTE);
      // Un tipo que no existe.
      expect(() => insert.run(note({ kind: 'idea' }))).toThrow(/CHECK/);
      // Un apunte sin texto.
      expect(() => insert.run(note({ text: '' }))).toThrow(/CHECK/);
      // Una fecha sin día.
      expect(() => insert.run(note({ kind: 'date' }))).toThrow(/CHECK/);
      // Un día que no es año-mes-día.
      expect(() => insert.run(note({ kind: 'date', due_on: '11/12/2026' }))).toThrow(/CHECK/);
      // Un tema que se repite cada año.
      expect(() => insert.run(note({ yearly: 1 }))).toThrow(/CHECK/);

      insert.run(note());
      const update = (sql: string) => () => raw.prepare(sql).run();
      expect(update(`UPDATE notes SET state = 'olvidado'`)).toThrow(/CHECK/);
      expect(update(`UPDATE notes SET importance = 'urgente'`)).toThrow(/CHECK/);
      expect(update(`UPDATE notes SET raise_count = -1`)).toThrow(/CHECK/);
    });
  });

  it('rechaza valores que no encajan con su campo', () => {
    withMigratedDb((raw) => {
      const insert = raw.prepare(INSERT_NOTE);
      // Un apunte sin identificador.
      expect(() => insert.run(note({ id: null }))).toThrow(/NOT NULL/);
      // Un día que no existe en el calendario, o un mes que no existe.
      expect(() => insert.run(note({ kind: 'date', due_on: '2027-02-29' }))).toThrow(/CHECK/);
      expect(() => insert.run(note({ kind: 'date', due_on: '2026-13-01' }))).toThrow(/CHECK/);
      // Un día con hora: los apuntes trabajan con días.
      expect(() => insert.run(note({ due_on: '2026-12-11T10:00' }))).toThrow(/CHECK/);
      // Un texto de más de una línea.
      expect(() => insert.run(note({ text: 'una línea\ny otra' }))).toThrow(/CHECK/);
      expect(() => insert.run(note({ text: 'una línea\ry otra' }))).toThrow(/CHECK/);

      // Un 29 de febrero que sí existe.
      insert.run(note({ kind: 'date', due_on: '2028-02-29', yearly: 1 }));
      const update = raw.prepare('UPDATE notes SET source_ids = ?, raise_count = ?');
      update.run('["a","b"]', 2);
      // `source_ids` es una lista JSON; `raise_count`, un número entero.
      expect(() => update.run('no es json', 0)).toThrow(/CHECK/);
      expect(() => update.run('{"a":1}', 0)).toThrow(/CHECK/);
      expect(() => update.run('[]', 0.5)).toThrow(/CHECK/);
    });
  });

  it('una DB v1 con turnos pasa a la 2: conserva todo, gana la tabla y deja una copia', () => {
    withTmpDb((dbPath) => {
      createV1Db(dbPath, [
        ['a', 'user', '2026-05-29T12:00:00.000Z'],
        ['b', 'assistant', '2026-05-29T12:00:05.000Z'],
      ]);
      expect(tablesOf(dbPath)).toEqual(['messages', 'meta']);

      const memory = new LocalMemory({ dbPath });
      try {
        expect(memory.schemaVersion()).toBe(2);
        expect(memory.getPending().map((e) => e.id)).toEqual(['a', 'b']);
        expect(memory.getMeta('letta_agent_id')).toBe('agent-1');
      } finally {
        memory.close();
      }
      expect(tablesOf(dbPath)).toEqual(['messages', 'meta', 'notes']);

      // La copia es la base tal como estaba: en la versión 1 y sin apuntes.
      const backupPath = `${dbPath}.v1.bak`;
      expect(existsSync(backupPath)).toBe(true);
      expect(tablesOf(backupPath)).toEqual(['messages', 'meta']);
      const backup = new Database(backupPath, { readonly: true });
      try {
        expect(backup.pragma('user_version', { simple: true })).toBe(1);
        expect(backup.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 2 });
      } finally {
        backup.close();
      }
    });
  });

  it('una DB v1 sin turnos pasa a la 2 sin dejar copia', () => {
    withTmpDb((dbPath) => {
      createV1Db(dbPath, []);
      new LocalMemory({ dbPath }).close();
      expect(tablesOf(dbPath)).toEqual(['messages', 'meta', 'notes']);
      expect(existsSync(`${dbPath}.v1.bak`)).toBe(false);
    });
  });

  it('una DB v0 con turnos llega a la 2 de una vez, con la copia de la v0', () => {
    withTmpDb((dbPath) => {
      createV0Db(dbPath, [['a', 'user', '2026-05-29T12:00:00.000Z']]);
      new LocalMemory({ dbPath }).close();
      expect(tablesOf(dbPath)).toEqual(['messages', 'meta', 'notes']);
      expect(existsSync(`${dbPath}.v0.bak`)).toBe(true);
      expect(existsSync(`${dbPath}.v1.bak`)).toBe(false);
    });
  });

  it('un arranque que se cortó tras crear la tabla se repite sin perder nada', () => {
    withTmpDb((dbPath) => {
      createV1Db(dbPath, [['a', 'user', '2026-05-29T12:00:00.000Z']]);
      new LocalMemory({ dbPath }).close();
      // El estado de un corte entre crear la tabla y anotar la versión: la
      // tabla está (aquí, además, con un apunte) y la base sigue en la 1.
      const raw = new Database(dbPath);
      try {
        raw.prepare(INSERT_NOTE).run(note());
        raw.pragma('user_version = 1');
      } finally {
        raw.close();
      }

      const memory = new LocalMemory({ dbPath });
      try {
        expect(memory.schemaVersion()).toBe(2);
        expect(memory.getPending().map((e) => e.id)).toEqual(['a']);
      } finally {
        memory.close();
      }
      const after = new Database(dbPath, { readonly: true });
      try {
        expect(after.prepare('SELECT id FROM notes').all()).toEqual([{ id: 'n1' }]);
      } finally {
        after.close();
      }
    });
  });

  it('reabrir una DB en la versión 2 no toca los apuntes ni vuelve a copiar', () => {
    withMigratedDb((raw, dbPath) => {
      raw.prepare(INSERT_NOTE).run(note());
      const memory = new LocalMemory({ dbPath });
      try {
        memory.save(makeEntry({ id: 'x' }));
      } finally {
        memory.close();
      }
      new LocalMemory({ dbPath }).close();
      expect(raw.prepare('SELECT id, text FROM notes').all()).toEqual([
        { id: 'n1', text: 'un tema' },
      ]);
      expect(existsSync(`${dbPath}.v1.bak`)).toBe(false);
    });
  });
});

describe('LocalMemory — lectura con filtros (ME-1, ADR 0037 §7)', () => {
  const early = '2026-05-29T11:00:00.000Z';
  const middle = '2026-05-29T12:00:00.000Z';
  const late = '2026-05-29T13:00:00.000Z';
  let memory: LocalMemory;

  beforeEach(() => {
    memory = new LocalMemory({ dbPath: ':memory:' });
  });

  afterEach(() => {
    memory.close();
  });

  it('lee entradas de todos los usuarios', () => {
    const first = makeEntry({ id: 'cliente', userId: 'me' });
    const second = makeEntry({ id: 'servidor', userId: 'default' });
    memory.save(first);
    memory.save(second);

    expect(memory.query({ limit: 10 })).toEqual([first, second]);
  });

  it('ordena por fecha y desempata por orden de guardado', () => {
    memory.save(makeEntry({ id: 'z', timestamp: middle }));
    memory.save(makeEntry({ id: 'antes', timestamp: early }));
    memory.save(makeEntry({ id: 'a', timestamp: middle }));

    expect(memory.query({ limit: 3 }).map((entry) => entry.id)).toEqual(['antes', 'z', 'a']);
  });

  it.each([undefined, 'newest', 'oldest'] as const)(
    'aplica el límite con keep=%s y devuelve en orden cronológico',
    (keep) => {
      memory.save(makeEntry({ id: 'z', timestamp: middle }));
      memory.save(makeEntry({ id: 'a', timestamp: middle }));
      memory.save(makeEntry({ id: 'antes', timestamp: early }));

      expect(memory.query({ limit: 2, keep }).map((entry) => entry.id)).toEqual(
        keep === 'oldest' ? ['antes', 'z'] : ['z', 'a'],
      );
    },
  );

  it('filtra por cualquiera de los roles indicados antes de aplicar el límite', () => {
    memory.save(makeEntry({ id: 'mensaje' }));
    memory.save(makeEntry({ id: 'respuesta', role: 'assistant' }));
    memory.save(makeEntry({ id: 'acción', role: 'tool' }));

    expect(
      memory.query({ roles: ['user', 'assistant'], limit: 2 }).map((entry) => entry.id),
    ).toEqual(['mensaje', 'respuesta']);
  });

  it('devuelve una lista vacía si se piden cero roles', () => {
    memory.save(makeEntry());
    expect(memory.query({ roles: [], limit: 10 })).toEqual([]);
  });

  it('compara los límites del periodo como instantes, se escriban como se escriban', () => {
    memory.save(makeEntry({ id: 'en punto', timestamp: middle }));

    // El mismo instante sin milésimas, y dicho en otra zona horaria.
    for (const instant of ['2026-05-29T12:00:00Z', '2026-05-29T14:00:00+02:00']) {
      expect(memory.query({ since: instant, limit: 10 }).map((entry) => entry.id)).toEqual([
        'en punto',
      ]);
      expect(memory.query({ until: instant, limit: 10 })).toEqual([]);
    }
  });

  it('un límite de periodo que no es una fecha no se da por bueno', () => {
    expect(() => memory.query({ since: 'ayer', limit: 10 })).toThrow(RangeError);
    expect(() => memory.query({ until: '', limit: 10 })).toThrow(RangeError);
  });

  it('dice que la entrada de partida no existe aunque el límite no valga', () => {
    expect(() => memory.query({ afterId: 'no-existe', limit: 0 })).toThrow(
      MemoryCursorNotFoundError,
    );
  });

  it('no confunde dos entradas vecinas cuando el orden de guardado pasa de 2^53', () => {
    withTmpDb((dbPath) => {
      new LocalMemory({ dbPath }).close();
      const raw = new Database(dbPath);
      try {
        const insert = raw.prepare(
          `INSERT INTO messages (rowid, id, user_id, role, text, timestamp)
           VALUES (?, ?, 'me', 'user', 'hola', ?)`,
        );
        // Tres filas con la misma hora. Como número de coma flotante, las dos
        // últimas posiciones valen lo mismo.
        insert.run(9007199254740991n, 'g0', middle);
        insert.run(9007199254740992n, 'g1', middle);
        insert.run(9007199254740993n, 'g2', middle);
      } finally {
        raw.close();
      }

      const big = new LocalMemory({ dbPath });
      try {
        const after = (afterId: string): string[] =>
          big.query({ afterId, limit: 10 }).map((entry) => entry.id);
        expect(after('g0')).toEqual(['g1', 'g2']);
        expect(after('g1')).toEqual(['g2']);
        expect(after('g2')).toEqual([]);
      } finally {
        big.close();
      }
    });
  });

  it('incluye el límite inferior y excluye el superior del periodo', () => {
    memory.save(makeEntry({ id: 'antes', timestamp: early }));
    memory.save(makeEntry({ id: 'inicio', timestamp: middle }));
    memory.save(makeEntry({ id: 'fin', timestamp: late }));

    expect(memory.query({ since: middle, limit: 10 }).map((entry) => entry.id)).toEqual([
      'inicio',
      'fin',
    ]);
    expect(memory.query({ until: late, limit: 10 }).map((entry) => entry.id)).toEqual([
      'antes',
      'inicio',
    ]);
    expect(
      memory.query({ since: middle, until: late, limit: 10 }).map((entry) => entry.id),
    ).toEqual(['inicio']);
  });

  it('lee estrictamente después del cursor por fecha y orden de guardado', () => {
    memory.save(makeEntry({ id: 'posterior', timestamp: late }));
    memory.save(makeEntry({ id: 'empate anterior', timestamp: middle }));
    memory.save(makeEntry({ id: "entrada de 'Shiro'", timestamp: middle }));
    memory.save(makeEntry({ id: 'empate posterior', timestamp: middle }));
    memory.save(makeEntry({ id: 'anterior', timestamp: early }));

    expect(
      memory.query({ afterId: "entrada de 'Shiro'", limit: 10 }).map((entry) => entry.id),
    ).toEqual(['empate posterior', 'posterior']);
  });

  it('lanza un error con nombre, que dice qué entrada falta, si el cursor no existe', () => {
    const read = (): MemoryEntry[] => memory.query({ afterId: 'cursor-perdido', limit: 10 });
    expect(read).toThrow(MemoryCursorNotFoundError);
    expect(read).toThrow('No existe la entrada de memoria con id cursor-perdido');
  });

  it('incluye o excluye las respuestas de turnos propios, incluso con metadatos ausentes', () => {
    memory.save(makeEntry({ id: 'propio', role: 'assistant', metadata: { origin: 'shiro' } }));
    memory.save(makeEntry({ id: 'sin metadatos', role: 'assistant' }));
    memory.save(makeEntry({ id: 'sin origen', role: 'assistant', metadata: {} }));
    memory.save(makeEntry({ id: 'ajeno', role: 'assistant', metadata: { origin: 'user' } }));
    memory.save(makeEntry({ id: 'herramienta', role: 'tool', metadata: { origin: 'shiro' } }));

    expect(memory.query({ ownTurn: true, limit: 10 }).map((entry) => entry.id)).toEqual(['propio']);
    expect(memory.query({ ownTurn: false, limit: 10 }).map((entry) => entry.id)).toEqual([
      'sin metadatos',
      'sin origen',
      'ajeno',
      'herramienta',
    ]);
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'devuelve una lista vacía para el límite inválido %s',
    (limit) => {
      memory.save(makeEntry());
      expect(memory.query({ limit })).toEqual([]);
    },
  );

  it('incluye entradas sincronizadas con Letta y pendientes', () => {
    const synced = makeEntry({ id: 'sincronizada' });
    const pending = makeEntry({ id: 'pendiente' });
    memory.save(synced);
    memory.markSynced(synced.id);
    memory.save(pending);

    expect(memory.query({ limit: 10 })).toEqual([synced, pending]);
  });

  it('combina roles, cursor, orden y límite para el repaso', () => {
    memory.save(makeEntry({ id: 'anterior' }));
    memory.save(makeEntry({ id: 'cursor', role: 'tool' }));
    memory.save(makeEntry({ id: 'acción', role: 'tool' }));
    memory.save(makeEntry({ id: 'mensaje' }));
    memory.save(makeEntry({ id: 'respuesta', role: 'assistant' }));
    memory.save(makeEntry({ id: 'siguiente' }));

    expect(
      memory
        .query({ roles: ['user', 'assistant'], afterId: 'cursor', keep: 'oldest', limit: 2 })
        .map((entry) => entry.id),
    ).toEqual(['mensaje', 'respuesta']);
  });
});
