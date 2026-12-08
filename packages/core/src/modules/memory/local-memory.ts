/**
 * LocalMemory — el registro local de la memoria, en SQLite.
 *
 * Rol (ver ADR 0017 y su enmienda del 2026-11-19): cada turno se guarda aquí
 * antes de empujarlo a Letta, y aquí se queda. De él salen el historial
 * reciente (`getRecent`), lo pendiente de sincronizar y, si hiciera falta,
 * la reindexación de Letta. No es un WAL que se vacía: es el registro
 * completo de la conversación.
 *
 * El esquema lleva versión (`PRAGMA user_version`). Al abrir una base de una
 * versión anterior se migra, dejando antes una copia junto al archivo.
 *
 * Síncrono por diseño: `better-sqlite3` es síncrono y las operaciones
 * sobre un archivo local son sub-ms; bloquear el event loop ese ratito
 * vale más que la complejidad de un wrapper asíncrono.
 *
 * No implementa `IMemoryModule` a propósito — el contrato público lo
 * cumple el `MemoryManager` (PR 4). LocalMemory es pieza interna del
 * paquete `memory` con métodos específicos del rol WAL.
 */

import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import Database, { type Database as DatabaseInstance, type Statement } from 'better-sqlite3';
import type { MemoryEntry, MemoryQuery, RecentOptions } from '../../interfaces/IMemoryModule.js';
import type { Logger } from '../../core/logger.js';
import { NoteStore, type NoteLimits } from './note-store.js';

/**
 * Versión del esquema de `memory.db`, guardada en `PRAGMA user_version`.
 *
 * - 0: bases creadas antes de versionar (sin marca).
 * - 1: tablas `messages` (rol `user`, `assistant` o `tool`) y `meta`, con sus
 *   índices. Es el esquema que ya había al introducir la versión, más el
 *   índice por tiempo que usa el historial reciente.
 * - 2: tabla `notes`, los apuntes del ADR 0037 §2. Los turnos no cambian.
 *
 * Para cambiar el esquema: sube este número y añade el paso en `migrate`.
 */
export const SCHEMA_VERSION = 2;

/**
 * Tope de la salida de una tool que se guarda en un turno `tool`. El resumen
 * legible del turno va aparte, en `text`; esto acota el detalle, que podía
 * ser un archivo entero y se quedaba para siempre.
 */
export const MAX_TOOL_OUTPUT_CHARS = 4_000;

/**
 * Normaliza la ruta del binario nativo antes de pasarla a better-sqlite3,
 * que internamente hace `require()` del `.node`.
 *
 * En el sidecar empaquetado (ADR 0024), el lanzador Tauri resuelve esta
 * ruta con `resource_dir()`, que en Windows devuelve un path con el
 * **prefijo verbatim `\\?\`** (long-path). Nuestro código de configs lo
 * tolera (usa `fs` normal), pero el resolver de módulos de `pkg` NO: al
 * hacer `require('\\?\D:\…\better_sqlite3.node')` mis-parsea el prefijo,
 * camina hacia la raíz del disco y revienta con `EISDIR lstat 'D:'`.
 * Quitamos el prefijo aquí, en el único punto donde la ruta llega a un
 * `require()` nativo.
 *
 * Devuelve `undefined` si el input es vacío/undefined — equivalente a no
 * pasar `nativeBinding` (better-sqlite3 resuelve solo, caso dev).
 */
export function normalizeNativeBinding(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined;
  // `\\?\UNC\servidor\share` → `\\servidor\share`
  if (raw.startsWith('\\\\?\\UNC\\')) return `\\${raw.slice(7)}`;
  // `\\?\D:\…` → `D:\…`
  if (raw.startsWith('\\\\?\\')) return raw.slice(4);
  return raw;
}

export interface LocalMemoryOptions {
  /**
   * Ruta al archivo SQLite. Usar `':memory:'` para tests — DB efímera
   * en RAM, no escribe en disco.
   */
  dbPath: string;
  logger?: Logger;
  /**
   * Ruta absoluta al binario nativo `better_sqlite3.node`. Solo necesario
   * cuando el proceso corre como ejecutable empaquetado (sidecar Tauri,
   * ADR 0024): `pkg`/`ncc` empaquetan el JS pero NO el addon nativo, que
   * debe cargarse desde un path real del disco junto al `.exe`. En
   * desarrollo (Node normal) se deja `undefined` y `better-sqlite3`
   * resuelve su binario por su cuenta.
   *
   * Si se omite, se intenta `process.env.SHIRO_SQLITE_NATIVE_BINDING`
   * como fallback — así el bootstrap del sidecar solo necesita exportar
   * esa env var (la setea el lanzador Tauri) sin tocar este código.
   */
  nativeBinding?: string;
  notes?: Partial<NoteLimits>;
}

/**
 * Fila tal como vive en SQLite. Solo uso interno; el caller siempre
 * recibe `MemoryEntry`.
 */
interface MessageRow {
  id: string;
  user_id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  timestamp: string;
  metadata: string | null;
  synced_at: string | null;
}

/**
 * Cuerpo de columnas de la tabla `messages`. Factorizado porque se usa tanto
 * en la creación (`CREATE TABLE IF NOT EXISTS`) como en la migración que
 * reconstruye la tabla para ampliar el CHECK del rol (ADR 0022 §6).
 */
const MESSAGES_COLUMNS_DDL = `
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  role       TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'tool')),
  text       TEXT NOT NULL,
  timestamp  TEXT NOT NULL,
  metadata   TEXT,
  synced_at  TEXT
`;

/**
 * Tabla de apuntes (ADR 0037 §2), que llega con la versión 2 del esquema. Un
 * apunte es una línea que Shiro escribe sobre algo a lo que merece la pena
 * volver: un tema abierto (`topic`) o una fecha (`date`). Aquí solo se crea
 * la tabla: quién la escribe y quién la lee llega con ME-2.
 *
 * La tabla impone lo que no cambia: los valores de cada campo, que el texto
 * es una sola línea, que una fecha tiene día (`due_on`, año-mes-día del
 * calendario local, y un día que existe: `date()` devuelve otra cosa si no)
 * y que solo una fecha se repite cada año. Los límites que se afinan con el
 * uso (cuántos apuntes caben, cuánto mide el texto) son de la configuración,
 * no de aquí. `source_ids` es una lista JSON con los ids de las entradas de
 * `messages` de las que salió el apunte.
 *
 * `id` lleva `NOT NULL` a propósito: en SQLite una clave primaria de texto
 * admite `NULL` si no se dice lo contrario.
 */
const NOTES_DDL = `
  CREATE TABLE IF NOT EXISTS notes (
    id          TEXT PRIMARY KEY NOT NULL,
    kind        TEXT NOT NULL CHECK(kind IN ('topic', 'date')),
    text        TEXT NOT NULL
                CHECK(text <> '' AND instr(text, char(10)) = 0 AND instr(text, char(13)) = 0),
    state       TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open', 'closed', 'dropped')),
    due_on      TEXT CHECK(due_on IS NULL OR date(due_on) IS due_on),
    yearly      INTEGER NOT NULL DEFAULT 0 CHECK(yearly IN (0, 1)),
    importance  TEXT NOT NULL DEFAULT 'normal' CHECK(importance IN ('low', 'normal', 'high')),
    source_ids  TEXT NOT NULL DEFAULT '[]'
                CHECK(CASE WHEN json_valid(source_ids) THEN json_type(source_ids) = 'array' ELSE 0 END),
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    raised_at   TEXT,
    raise_count INTEGER NOT NULL DEFAULT 0
                CHECK(typeof(raise_count) = 'integer' AND raise_count >= 0),
    CHECK(kind <> 'date' OR due_on IS NOT NULL),
    CHECK(yearly = 0 OR kind = 'date')
  );

  CREATE INDEX IF NOT EXISTS idx_notes_open_due
    ON notes(due_on) WHERE state = 'open';
`;

/**
 * La entrada que se dio como `afterId` a {@link LocalMemory.query} no existe:
 * se borró, o nunca se guardó. Es un error con nombre para que quien lleva
 * la cuenta de por dónde va (el repaso de los apuntes) pueda reconocerlo y
 * empezar de nuevo, en vez de quedarse leyendo una lista vacía.
 */
export class MemoryCursorNotFoundError extends Error {
  override readonly name = 'MemoryCursorNotFoundError';
}

/**
 * Lleva un límite de periodo a la forma en que se guardan las marcas de
 * tiempo (la de `toISOString()`). Las marcas se comparan como texto, y el
 * mismo instante se puede escribir de varias maneras (sin milésimas, con otra
 * zona): sin esto, `…12:00:00Z` dejaría fuera lo guardado a esa hora en punto.
 */
function toStoredInstant(value: string, name: 'since' | 'until'): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new RangeError(`LocalMemory.query: «${name}» no es una fecha: ${value}`);
  }
  return new Date(ms).toISOString();
}

export class LocalMemory {
  readonly notes: NoteStore;

  private readonly db: DatabaseInstance;
  private readonly logger: Logger | undefined;

  private readonly stmtInsert: Statement;
  private readonly stmtGetPending: Statement;
  private readonly stmtGetPendingLimited: Statement;
  private readonly stmtGetRecent: Statement;
  private readonly stmtGetRecentAnyUser: Statement;
  private readonly stmtMarkSynced: Statement;
  private readonly stmtClear: Statement;
  private readonly stmtClearAll: Statement;
  private readonly stmtClearSince: Statement;
  private readonly stmtCountAll: Statement;
  private readonly stmtCountSince: Statement;
  private readonly stmtDeleteMeta: Statement;
  private readonly stmtDeleteMetaIfEquals: Statement;
  private readonly stmtMarkAllUnsynced: Statement;
  private readonly stmtPendingCount: Statement;
  private readonly stmtGetMeta: Statement;
  private readonly stmtSetMeta: Statement;

  constructor(options: LocalMemoryOptions) {
    // `better-sqlite3` no crea el directorio padre: si no existe la
    // apertura lanza con "Cannot open database because the directory
    // does not exist". Lo creamos idempotente; `recursive: true` es
    // no-op si ya está.
    if (options.dbPath !== ':memory:') {
      mkdirSync(dirname(options.dbPath), { recursive: true });
    }

    // `nativeBinding` apunta al addon nativo cuando corremos empaquetados
    // (sidecar). Si no se pasa, cae a la env var; si tampoco, `undefined`
    // y better-sqlite3 resuelve solo (caso dev). Pasar `undefined` a las
    // opciones es equivalente a no pasarlo.
    const rawBinding = options.nativeBinding ?? process.env.SHIRO_SQLITE_NATIVE_BINDING;
    const nativeBinding = normalizeNativeBinding(rawBinding);
    this.db = new Database(
      options.dbPath,
      nativeBinding !== undefined ? { nativeBinding } : undefined,
    );
    this.logger = options.logger?.child({ module: 'LocalMemory' });

    try {
      // La versión se mira antes que nada: una base de un programa más nuevo
      // no se modifica, ni siquiera su modo de diario.
      this.assertSupportedVersion(options.dbPath);

      // WAL mode de SQLite: mejor concurrencia entre reads y writes.
      // No aplica a DBs en memoria (`:memory:`) — silenciamos esa diferencia.
      if (options.dbPath !== ':memory:') {
        this.db.pragma('journal_mode = WAL');
      }
      // Lo que se borra se pisa con ceros en vez de quedar en páginas libres:
      // borrar es una decisión del dueño (ADR 0017, nota 2026-11-28).
      this.db.pragma('secure_delete = ON');

      this.migrate(options.dbPath);
      this.notes = new NoteStore(this.db, options.notes);
    } catch (err) {
      // Sin esto el archivo quedaba abierto (y en Windows, bloqueado).
      this.db.close();
      throw err;
    }

    this.stmtInsert = this.db.prepare(
      `INSERT INTO messages (id, user_id, role, text, timestamp, metadata)
       VALUES (@id, @user_id, @role, @text, @timestamp, @metadata)`,
    );
    this.stmtGetPending = this.db.prepare(
      `SELECT id, user_id, role, text, timestamp, metadata, synced_at
       FROM messages
       WHERE synced_at IS NULL
       ORDER BY timestamp ASC, id ASC`,
    );
    this.stmtGetPendingLimited = this.db.prepare(
      `SELECT id, user_id, role, text, timestamp, metadata, synced_at
       FROM messages
       WHERE synced_at IS NULL
       ORDER BY timestamp ASC, id ASC
       LIMIT ?`,
    );
    // Los últimos del usuario, del más reciente al más antiguo; quien llama
    // les da la vuelta. Usa el índice `idx_messages_user_time`. A igual marca
    // de tiempo manda el orden en que se guardaron (`rowid`).
    this.stmtGetRecent = this.db.prepare(
      `SELECT id, user_id, role, text, timestamp, metadata, synced_at
       FROM messages
       WHERE user_id = @user_id
         AND (@exclude_id IS NULL OR id <> @exclude_id)
       ORDER BY timestamp DESC, rowid DESC
       LIMIT @limit`,
    );
    // Lo mismo sin separar por usuario. Usa `idx_messages_time`.
    this.stmtGetRecentAnyUser = this.db.prepare(
      `SELECT id, user_id, role, text, timestamp, metadata, synced_at
       FROM messages
       WHERE (@exclude_id IS NULL OR id <> @exclude_id)
       ORDER BY timestamp DESC, rowid DESC
       LIMIT @limit`,
    );
    this.stmtMarkSynced = this.db.prepare(`UPDATE messages SET synced_at = ? WHERE id = ?`);
    this.stmtClear = this.db.prepare(`DELETE FROM messages WHERE user_id = ?`);
    this.stmtClearAll = this.db.prepare(`DELETE FROM messages`);
    // Los instantes se guardan como texto ISO en UTC: se comparan como texto.
    this.stmtClearSince = this.db.prepare(`DELETE FROM messages WHERE timestamp >= ?`);
    this.stmtCountAll = this.db.prepare(`SELECT COUNT(*) AS n FROM messages`);
    this.stmtCountSince = this.db.prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE timestamp >= ?`,
    );
    this.stmtDeleteMeta = this.db.prepare(`DELETE FROM meta WHERE key = ?`);
    this.stmtDeleteMetaIfEquals = this.db.prepare(`DELETE FROM meta WHERE key = ? AND value = ?`);
    this.stmtMarkAllUnsynced = this.db.prepare(
      `UPDATE messages SET synced_at = NULL WHERE synced_at IS NOT NULL`,
    );
    this.stmtPendingCount = this.db.prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE synced_at IS NULL`,
    );
    this.stmtGetMeta = this.db.prepare(`SELECT value FROM meta WHERE key = ?`);
    this.stmtSetMeta = this.db.prepare(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
  }

  /**
   * Persiste una entrada. Síncrono. Lanza si el `id` ya existía —
   * los callers deben generar UUID nuevos por entry (ver ADR 0017).
   */
  save(entry: MemoryEntry): void {
    const metadata = entry.role === 'tool' ? capToolOutput(entry.metadata) : entry.metadata;
    this.stmtInsert.run({
      id: entry.id,
      user_id: entry.userId,
      role: entry.role,
      text: entry.text,
      timestamp: entry.timestamp,
      metadata: metadata ? JSON.stringify(metadata) : null,
    });
  }

  /**
   * Los últimos `limit` turnos del usuario, del más antiguo al más reciente,
   * estén o no sincronizados con Letta. Es la fuente del historial reciente:
   * local, inmediata y disponible con Letta apagado.
   */
  getRecent(userId: string, limit: number, options: RecentOptions = {}): MemoryEntry[] {
    if (!isUsableLimit(limit)) return [];
    const rows = this.stmtGetRecent.all({
      user_id: userId,
      exclude_id: options.excludeId ?? null,
      limit,
    }) as MessageRow[];
    return rows.reverse().map(rowToEntry);
  }

  /**
   * Como `getRecent`, pero de toda la conversación, hable quien hable. Es lo
   * que usa el `MemoryManager`: la memoria es de un solo dueño y el `user_id`
   * de cada turno dice quién lo guardó, no separa memorias.
   */
  getRecentAnyUser(limit: number, options: RecentOptions = {}): MemoryEntry[] {
    if (!isUsableLimit(limit)) return [];
    const rows = this.stmtGetRecentAnyUser.all({
      exclude_id: options.excludeId ?? null,
      limit,
    }) as MessageRow[];
    return rows.reverse().map(rowToEntry);
  }

  /**
   * Lectura con filtros (ADR 0037 §7), de toda la conversación, hable quien
   * hable. El orden es estable: por `timestamp` y, a igual marca, por orden
   * de guardado. El resultado sale siempre del más antiguo al más reciente;
   * `keep` solo decide con cuáles se queda si hay más que `limit`.
   *
   * Lanza {@link MemoryCursorNotFoundError} si `afterId` no existe, también
   * con un `limit` que no valga, y `RangeError` si `since` o `until` no son
   * una fecha. Un `limit` que no sea un entero positivo no devuelve nada.
   */
  query({ roles, since, until, afterId, ownTurn, limit, keep }: MemoryQuery): MemoryEntry[] {
    const sinceAt = since === undefined ? undefined : toStoredInstant(since, 'since');
    const untilAt = until === undefined ? undefined : toStoredInstant(until, 'until');

    // La entrada de partida y las filas se leen en una sola transacción: las
    // dos lecturas ven el mismo estado de la base aunque otro programa borre
    // entre medias.
    const read = this.db.transaction((): MemoryEntry[] => {
      const conditions: string[] = [];
      const params: (string | number | bigint)[] = [];
      if (afterId !== undefined) {
        const cursor = this.db
          .prepare('SELECT timestamp, rowid FROM messages WHERE id = ?')
          .safeIntegers()
          .get(afterId) as { timestamp: string; rowid: bigint } | undefined;
        if (cursor === undefined) {
          throw new MemoryCursorNotFoundError(`No existe la entrada de memoria con id ${afterId}`);
        }
        conditions.push('(timestamp, rowid) > (?, ?)');
        params.push(cursor.timestamp, cursor.rowid);
      }
      // Después de buscar la entrada de partida: que no exista se dice siempre.
      if (!isUsableLimit(limit)) return [];
      if (roles !== undefined) {
        conditions.push('role IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(roles));
      }
      if (sinceAt !== undefined) {
        conditions.push('timestamp >= ?');
        params.push(sinceAt);
      }
      if (untilAt !== undefined) {
        conditions.push('timestamp < ?');
        params.push(untilAt);
      }
      if (ownTurn !== undefined) {
        conditions.push(
          "COALESCE(role = 'assistant' AND json_extract(metadata, '$.origin') = 'shiro', 0) = ?",
        );
        params.push(Number(ownTurn));
      }

      const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`;
      const direction = keep === 'oldest' ? 'ASC' : 'DESC';
      const rows = this.db
        .prepare(
          `SELECT id, user_id, role, text, timestamp, metadata, synced_at
           FROM messages ${where}
           ORDER BY timestamp ${direction}, rowid ${direction}
           LIMIT ?`,
        )
        .all(...params, limit) as MessageRow[];
      if (direction === 'DESC') rows.reverse();
      return rows.map(rowToEntry);
    });
    return read();
  }

  /**
   * Devuelve las entradas pendientes de sincronizar (synced_at IS NULL)
   * en orden cronológico ASC. Opcional `limit` para acotar batches.
   */
  getPending(limit?: number): MemoryEntry[] {
    const rows =
      limit !== undefined
        ? (this.stmtGetPendingLimited.all(limit) as MessageRow[])
        : (this.stmtGetPending.all() as MessageRow[]);
    return rows.map(rowToEntry);
  }

  /**
   * Marca una entrada como sincronizada con Letta. Si el `id` no existe,
   * la sentencia simplemente no afecta a ninguna fila (no lanza).
   */
  markSynced(id: string, syncedAt: string = new Date().toISOString()): void {
    this.stmtMarkSynced.run(syncedAt, id);
  }

  /** Borra todas las entradas del usuario indicado. Síncrono. */
  clear(userId: string): void {
    const result = this.stmtClear.run(userId);
    this.logger?.debug(`clear(${userId}): ${result.changes} filas borradas`);
  }

  /**
   * Borra toda la conversación y sus apuntes. Devuelve cuántos turnos borró.
   * Síncrono.
   */
  clearAll(): number {
    const now = new Date();
    const { turns, notes } = this.db.transaction(() => {
      const turns = this.stmtClearAll.run().changes;
      const notes = this.notes.clearAll(now);
      return { turns, notes };
    })();
    this.logger?.debug(`clearAll: ${String(turns)} turnos y ${String(notes)} apuntes borrados`);
    this.scrubJournal();
    return turns;
  }

  /**
   * Borra los turnos y los apuntes creados o cambiados desde ese instante,
   * incluido. `since` es una fecha ISO en UTC, como las que se guardan.
   * Devuelve cuántos turnos borró. Síncrono.
   */
  clearSince(since: string): number {
    const now = new Date();
    const { turns, notes } = this.db.transaction(() => {
      const turns = this.stmtClearSince.run(since).changes;
      const notes = this.notes.clearSince(since, now);
      return { turns, notes };
    })();
    this.logger?.debug(
      `clearSince(${since}): ${String(turns)} turnos y ${String(notes)} apuntes borrados`,
    );
    this.scrubJournal();
    return turns;
  }

  /**
   * Vacía el diario (`-wal`), donde siguen las páginas de antes del borrado.
   * Si otra conexión está leyendo, SQLite no puede y lo deja para el próximo
   * punto de control: no es un error.
   */
  private scrubJournal(): void {
    try {
      // Con otro lector, SQLite esperaría lo que diga `busy_timeout`, que son
      // segundos con el servidor parado: para esto se espera poco.
      const patience = this.db.pragma('busy_timeout', { simple: true }) as number;
      this.db.pragma('busy_timeout = 100');
      let rows: { busy?: number }[];
      try {
        // SQLite no lanza si no puede: lo dice en la fila que devuelve.
        rows = this.db.pragma('wal_checkpoint(TRUNCATE)') as { busy?: number }[];
      } finally {
        this.db.pragma(`busy_timeout = ${String(patience)}`);
      }
      if (rows[0]?.busy === 1) {
        this.logger?.warn(
          'el diario de la memoria no se pudo vaciar tras borrar (otro programa la está leyendo): lo borrado sigue en el archivo -wal hasta el próximo punto de control',
        );
      }
    } catch (err) {
      this.logger?.warn(`no se pudo vaciar el diario tras borrar: ${String(err)}`);
    }
  }

  /** Cuántos turnos hay desde ese instante, o en total si no se da. No borra. */
  countSince(since?: string): number {
    const row = (
      since === undefined ? this.stmtCountAll.get() : this.stmtCountSince.get(since)
    ) as { n: number };
    return row.n;
  }

  /** Conteo de pendientes. Útil para diagnostics del drainer. */
  pendingCount(): number {
    const row = this.stmtPendingCount.get() as { n: number };
    return row.n;
  }

  /**
   * Lee un valor de la tabla clave-valor `meta`. Devuelve `undefined`
   * si la clave no existe. Uso actual: persistir el `agent_id` de Letta
   * auto-provisionado para que sobreviva reinicios (ver ADR 0018).
   */
  getMeta(key: string): string | undefined {
    const row = this.stmtGetMeta.get(key) as { value: string } | undefined;
    return row?.value;
  }

  /** Inserta o actualiza un valor en la tabla `meta`. Síncrono. */
  setMeta(key: string, value: string): void {
    this.stmtSetMeta.run(key, value);
  }

  /** Olvida un valor de la tabla `meta`. No falla si la clave no existe. */
  deleteMeta(key: string): void {
    this.stmtDeleteMeta.run(key);
  }

  /**
   * Olvida un valor de `meta` solo si sigue siendo `value`. Devuelve `true`
   * si lo borró. Sirve para dar algo por hecho sin pisar un cambio que llegó
   * mientras se hacía.
   */
  deleteMetaIfEquals(key: string, value: string): boolean {
    return this.stmtDeleteMetaIfEquals.run(key, value).changes > 0;
  }

  /**
   * Deja todos los turnos como pendientes de enviar, sin tocarlos. Devuelve
   * cuántos constaban como enviados.
   */
  markAllUnsynced(): number {
    return this.stmtMarkAllUnsynced.run().changes;
  }

  /**
   * Deja todos los turnos como pendientes de enviar y olvida un valor de
   * `meta`, en una sola transacción. Es la base de `reindex-memory`: los
   * turnos no se tocan, solo la marca de que ya se enviaron. Devuelve cuántos
   * estaban enviados y el valor que se olvida.
   */
  resetSync(metaKey: string): { turns: number; previous: string | undefined } {
    return this.db.transaction(() => {
      const previous = this.getMeta(metaKey);
      const result = this.db
        .prepare(`UPDATE messages SET synced_at = NULL WHERE synced_at IS NOT NULL`)
        .run();
      this.db.prepare(`DELETE FROM meta WHERE key = ?`).run(metaKey);
      return { turns: result.changes, previous };
    })();
  }

  /** Versión del esquema de la base abierta (`PRAGMA user_version`). */
  schemaVersion(): number {
    return this.db.pragma('user_version', { simple: true }) as number;
  }

  /** Cuánto ocupa la base y cuántos turnos guarda. Para el log de arranque. */
  stats(): { turns: number; bytes: number } {
    const { n } = this.db.prepare(`SELECT COUNT(*) AS n FROM messages`).get() as { n: number };
    const pages = this.db.pragma('page_count', { simple: true }) as number;
    const pageSize = this.db.pragma('page_size', { simple: true }) as number;
    return { turns: n, bytes: pages * pageSize };
  }

  /** Cierra la conexión. Llamar en shutdown del server. */
  close(): void {
    this.db.close();
  }

  /**
   * Una base de una versión posterior no se abre: la creó un programa más
   * nuevo y este no sabe qué hay dentro. Se comprueba antes de cualquier
   * escritura, para no tocarla.
   */
  private assertSupportedVersion(dbPath: string): void {
    const current = this.schemaVersion();
    if (current <= SCHEMA_VERSION) return;
    throw new Error(
      `LocalMemory: ${dbPath} tiene el esquema en la versión ${String(current)} y este programa ` +
        `entiende hasta la ${String(SCHEMA_VERSION)}. La creó una versión más nueva de Shiro: ` +
        'actualiza el programa o apunta a otra base de datos. No se ha tocado.',
    );
  }

  /**
   * Lleva la base a `SCHEMA_VERSION`, paso a paso desde la versión que tenga.
   * Ningún paso hace nada si ya está aplicado, así que un arranque que se
   * cortó a medias se repite sin daño: la versión solo se anota al final.
   */
  private migrate(dbPath: string): void {
    const current = this.schemaVersion();
    if (current === SCHEMA_VERSION) return;
    this.backupBeforeMigration(dbPath, current);
    // v0 → v1: una base nueva, o anterior a que el esquema llevara versión.
    if (current < 1) this.initSchema();
    // v1 → v2: la tabla de apuntes. Los turnos no se tocan.
    if (current < 2) this.db.exec(NOTES_DDL);
    this.db.pragma(`user_version = ${String(SCHEMA_VERSION)}`);
  }

  /**
   * Antes de migrar una base que ya tiene turnos, deja una copia tal como
   * estaba en `<archivo>.v<versión>.bak`. Si esa copia ya existe no se pisa:
   * es de un intento anterior y es la buena. Si no se puede copiar, no se
   * migra.
   *
   * La copia se escribe en un `.tmp` y se renombra al terminar: así un `.bak`
   * que existe está siempre entero, aunque un arranque se cortara a mitad.
   */
  private backupBeforeMigration(dbPath: string, fromVersion: number): void {
    if (dbPath === ':memory:' || !this.hasTurns()) return;
    const backupPath = `${dbPath}.v${String(fromVersion)}.bak`;
    if (existsSync(backupPath)) {
      this.logger?.info(`ya hay una copia previa a la migración en ${backupPath}; no se pisa`);
      return;
    }
    const tmpPath = `${backupPath}.tmp`;
    try {
      // Resto de un arranque que se cortó a mitad de copia.
      rmSync(tmpPath, { force: true });
      this.db.prepare('VACUUM INTO ?').run(tmpPath);
      renameSync(tmpPath, backupPath);
    } catch (err) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // No se puede quitar (no es un archivo, o lo tiene otro proceso): se queda.
      }
      throw new Error(
        `LocalMemory: no se pudo copiar ${dbPath} a ${backupPath} antes de migrar el esquema; ` +
          'no se ha migrado. La copia ocupa lo mismo que la base: comprueba que hay espacio y ' +
          'permiso de escritura en esa carpeta y vuelve a arrancar.',
        { cause: err },
      );
    }
    this.logger?.info(
      `esquema de memoria v${String(fromVersion)} → v${String(SCHEMA_VERSION)}: copia previa en ${backupPath}`,
    );
  }

  /** ¿Hay algún turno guardado? Falso también si la tabla aún no existe. */
  private hasTurns(): boolean {
    const table = this.db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'`)
      .get();
    if (table === undefined) return false;
    return this.db.prepare(`SELECT 1 FROM messages LIMIT 1`).get() !== undefined;
  }

  private initSchema(): void {
    // Tablas primero (DBs nuevas nacen ya con el CHECK que incluye 'tool').
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (${MESSAGES_COLUMNS_DDL});

      CREATE TABLE IF NOT EXISTS meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Migración: DBs creadas antes de ADR 0022 §6 tienen el CHECK viejo
    // (solo user/assistant) y rechazarían un INSERT con role 'tool'. La
    // reconstruimos en sitio. No-op en DBs nuevas (ya traen 'tool').
    this.migrateRoleCheck();

    // Índices al final — tras la migración, para que queden sobre la tabla
    // definitiva (la reconstrucción descarta los índices de la tabla vieja).
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_pending
        ON messages(timestamp) WHERE synced_at IS NULL;

      CREATE INDEX IF NOT EXISTS idx_messages_user_time
        ON messages(user_id, timestamp);

      CREATE INDEX IF NOT EXISTS idx_messages_time
        ON messages(timestamp);
    `);
  }

  /**
   * Amplía el CHECK del rol para admitir `'tool'` en DBs ya existentes
   * (ADR 0022 §6). SQLite no permite alterar un CHECK in-place, así que se
   * reconstruye la tabla: rename → create nueva → copy → drop. Idempotente:
   * si el CHECK ya incluye `'tool'` (DB nueva o ya migrada), no hace nada.
   */
  private migrateRoleCheck(): void {
    const row = this.db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'`)
      .get() as { sql: string } | undefined;
    if (row === undefined || row.sql.includes("'tool'")) return;

    this.logger?.info('migrando schema de memoria: el rol ahora admite turnos tool (ADR 0022)');
    const migrate = this.db.transaction(() => {
      this.db.exec(`ALTER TABLE messages RENAME TO messages_old;`);
      this.db.exec(`CREATE TABLE messages (${MESSAGES_COLUMNS_DDL});`);
      this.db.exec(
        `INSERT INTO messages (id, user_id, role, text, timestamp, metadata, synced_at)
         SELECT id, user_id, role, text, timestamp, metadata, synced_at FROM messages_old;`,
      );
      this.db.exec(`DROP TABLE messages_old;`);
    });
    migrate();
  }
}

/**
 * Devuelve la metadata de un turno `tool` con la salida recortada a
 * `MAX_TOOL_OUTPUT_CHARS` si la pasaba. No modifica el objeto recibido.
 */
function capToolOutput(
  metadata: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (metadata?.kind !== 'tool') return metadata;
  const result = metadata.result;
  if (typeof result !== 'object' || result === null) return metadata;
  const output = (result as { output?: unknown }).output;
  if (typeof output !== 'string' || output.length <= MAX_TOOL_OUTPUT_CHARS) return metadata;
  const missing = output.length - MAX_TOOL_OUTPUT_CHARS;
  return {
    ...metadata,
    result: {
      ...result,
      output: `${output.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…[recortado: faltan ${String(missing)} caracteres]`,
    },
  };
}

/** Un `LIMIT` que SQLite acepta y que pide algo: entero y positivo. */
function isUsableLimit(limit: number): boolean {
  return Number.isSafeInteger(limit) && limit > 0;
}

function rowToEntry(row: MessageRow): MemoryEntry {
  const entry: MemoryEntry = {
    id: row.id,
    userId: row.user_id,
    role: row.role,
    text: row.text,
    timestamp: row.timestamp,
  };
  if (row.metadata !== null) {
    entry.metadata = JSON.parse(row.metadata) as Record<string, unknown>;
  }
  return entry;
}
