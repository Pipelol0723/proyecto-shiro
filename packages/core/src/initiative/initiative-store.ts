/**
 * Lo que la iniciativa recuerda entre arranques (ADR 0036 §6 y §8). Hoy, solo
 * el nivel elegido en la app, que manda sobre el del YAML.
 *
 * Vive en el mismo archivo SQLite que la memoria local, para que la copia y la
 * restauración lo cubran, con conexión y tabla propias. No toca
 * `PRAGMA user_version` ni las migraciones, que son de `LocalMemory`. Borrar
 * la memoria no lo borra: es un ajuste, no conversación.
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database, { type Database as DatabaseInstance, type Statement } from 'better-sqlite3';
import type { Logger } from '../core/logger.js';
import { normalizeNativeBinding } from '../modules/memory/local-memory.js';
import { isInitiativeLevel, type InitiativeLevel } from '../types/initiative.js';

export interface InitiativeStoreOptions {
  dbPath: string;
  logger?: Logger;
  nativeBinding?: string;
}

export class InitiativeStore {
  private readonly db: DatabaseInstance;
  private readonly logger: Logger | undefined;
  private readonly selectLevel: Statement<[], { value: string }>;
  private readonly upsertLevel: Statement<[InitiativeLevel]>;

  constructor(options: InitiativeStoreOptions) {
    this.logger = options.logger?.child({ module: 'InitiativeStore' });
    if (options.dbPath !== ':memory:') mkdirSync(dirname(options.dbPath), { recursive: true });
    const nativeBinding = normalizeNativeBinding(
      options.nativeBinding ?? process.env.SHIRO_SQLITE_NATIVE_BINDING,
    );
    this.db = new Database(options.dbPath, nativeBinding ? { nativeBinding } : undefined);
    try {
      this.db.pragma('busy_timeout = 1000');
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS initiative_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
      );
      this.selectLevel = this.db.prepare(
        "SELECT value FROM initiative_settings WHERE key = 'level'",
      );
      this.upsertLevel = this.db.prepare(`
        INSERT INTO initiative_settings (key, value) VALUES ('level', ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value
      `);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  /** El nivel elegido en la app, si se eligió alguno. Lanza si no se puede leer. */
  getLevel(): InitiativeLevel | undefined {
    const row = this.selectLevel.get();
    if (row === undefined) return undefined;
    if (isInitiativeLevel(row.value)) return row.value;
    this.logger?.warn('se ignora el nivel de iniciativa guardado porque no es válido');
    return undefined;
  }

  /** Guarda el nivel elegido en la app. Lanza si no se puede guardar. */
  setLevel(level: InitiativeLevel): void {
    this.upsertLevel.run(level);
  }

  close(): void {
    if (this.db.open) this.db.close();
  }
}
