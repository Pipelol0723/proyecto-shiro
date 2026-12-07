/**
 * Lo que la iniciativa recuerda entre arranques (ADR 0036 §6 y §8): el nivel
 * elegido en la app, que manda sobre el del YAML, y las cuentas de los intentos
 * espontáneos y de los turnos sin respuesta.
 *
 * Vive en el mismo archivo SQLite que la memoria local, para que la copia y la
 * restauración lo cubran, con conexión y tablas propias. No toca
 * `PRAGMA user_version` ni las migraciones, que son de `LocalMemory`. Borrar
 * la memoria conserva el nivel y las cuentas.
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

/** Las cuentas de las reglas 7 y 8 del ADR 0036 §6. */
export interface InitiativePacing {
  /** Cuándo acabó el último intento espontáneo, en ms desde la época. Falta si no hubo ninguno. */
  lastAttemptEndedAt?: number;
  /** Turnos espontáneos entregados seguidos sin que el dueño dijera nada. */
  unanswered: number;
}

type PacingKey = 'last_attempt_ended_at' | 'unanswered';

function isValidPacingValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export class InitiativeStore {
  private readonly db: DatabaseInstance;
  private readonly logger: Logger | undefined;
  private readonly selectLevel: Statement<[], { value: string }>;
  private readonly upsertLevel: Statement<[InitiativeLevel]>;
  private readonly selectPacing: Statement<[], { key: PacingKey; value: unknown }>;
  private readonly upsertPacing: Statement<[PacingKey, number]>;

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
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS initiative_pacing (key TEXT PRIMARY KEY, value INTEGER NOT NULL)',
      );
      this.selectLevel = this.db.prepare(
        "SELECT value FROM initiative_settings WHERE key = 'level'",
      );
      this.upsertLevel = this.db.prepare(`
        INSERT INTO initiative_settings (key, value) VALUES ('level', ?)
        ON CONFLICT (key) DO UPDATE SET value = excluded.value
      `);
      this.selectPacing = this.db.prepare(
        "SELECT key, value FROM initiative_pacing WHERE key IN ('last_attempt_ended_at', 'unanswered')",
      );
      this.upsertPacing = this.db.prepare(`
        INSERT INTO initiative_pacing (key, value) VALUES (?, ?)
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

  /** Lanza si no se puede leer. */
  getPacing(): InitiativePacing {
    const pacing: InitiativePacing = { unanswered: 0 };
    for (const { key, value } of this.selectPacing.all()) {
      if (!isValidPacingValue(value)) {
        this.logger?.warn(`se ignora la cuenta de iniciativa ${key} porque no es válida`);
        continue;
      }
      if (key === 'last_attempt_ended_at') {
        pacing.lastAttemptEndedAt = value;
      } else {
        pacing.unanswered = value;
      }
    }
    return pacing;
  }

  /** Anota el final de un intento espontáneo. Lanza si no se puede guardar. */
  recordAttemptEnd(at: number): void {
    this.setPacingValue('last_attempt_ended_at', at);
  }

  /** Guarda cuántos turnos espontáneos seguidos lleva sin respuesta. Lanza si no se puede guardar. */
  setUnanswered(count: number): void {
    this.setPacingValue('unanswered', count);
  }

  private setPacingValue(key: PacingKey, value: number): void {
    if (!isValidPacingValue(value)) {
      throw new RangeError(`la cuenta de iniciativa ${key} debe ser un entero seguro no negativo`);
    }
    this.upsertPacing.run(key, value);
  }

  close(): void {
    if (this.db.open) this.db.close();
  }
}
