/**
 * El modo de actividad del dueño, guardado entre arranques (ADR 0035 §3 y
 * ADR 0037 §6). Si el servidor se reinicia en mitad de un directo, el modo
 * sigue puesto y los turnos siguen siendo públicos.
 *
 * Vive en el mismo archivo SQLite que la memoria privada, para que la copia y
 * la restauración lo cubran, con conexión y tabla propias. No toca
 * `PRAGMA user_version` ni las migraciones, que son de `LocalMemory`. Borrar
 * la memoria conserva el modo.
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database, { type Database as DatabaseInstance, type Statement } from 'better-sqlite3';
import { normalizeNativeBinding } from '../modules/memory/local-memory.js';
import { isActivityMode, type ActivityMode } from '../types/activity.js';

export interface PresenceStoreOptions {
  dbPath: string;
  nativeBinding?: string;
}

export class PresenceStore {
  private readonly db: DatabaseInstance;
  private readonly selectActivity: Statement<[], { value: string }>;
  private readonly upsertActivity: Statement<[ActivityMode]>;

  constructor(options: PresenceStoreOptions) {
    if (options.dbPath !== ':memory:') mkdirSync(dirname(options.dbPath), { recursive: true });
    const nativeBinding = normalizeNativeBinding(
      options.nativeBinding ?? process.env.SHIRO_SQLITE_NATIVE_BINDING,
    );
    this.db = new Database(options.dbPath, nativeBinding ? { nativeBinding } : undefined);
    try {
      this.db.pragma('busy_timeout = 1000');
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS presence_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
      );
      this.selectActivity = this.db.prepare(
        "SELECT value FROM presence_state WHERE key = 'activity'",
      );
      this.upsertActivity = this.db.prepare(`
        INSERT INTO presence_state (key, value) VALUES ('activity', ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value
      `);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  /**
   * El modo guardado, o `undefined` si nunca se guardó ninguno. Lanza si no se
   * puede leer o si lo guardado no es un modo: quien lo llama no sabe entonces
   * si había un modo público puesto.
   */
  getActivity(): ActivityMode | undefined {
    const row = this.selectActivity.get();
    if (row === undefined) return undefined;
    if (isActivityMode(row.value)) return row.value;
    throw new Error('el modo de actividad guardado no es válido');
  }

  /** Guarda el modo. Lanza si no se puede guardar. */
  setActivity(mode: ActivityMode): void {
    this.upsertActivity.run(mode);
  }

  close(): void {
    if (this.db.open) this.db.close();
  }
}
