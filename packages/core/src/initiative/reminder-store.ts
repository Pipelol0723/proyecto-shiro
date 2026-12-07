/**
 * Los recordatorios y temporizadores que el dueño pide (ADR 0036 §3 y §6). Un
 * temporizador es un recordatorio que se pidió con una duración.
 *
 * Viven en el mismo archivo SQLite que la memoria local, para que la copia y
 * la restauración los cubran, con conexión y tabla propias. No toca
 * `PRAGMA user_version` ni las migraciones, que son de `LocalMemory`.
 *
 * En el bloque 1 los únicos pendientes son recordatorios, así que «pendiente»
 * es un estado de esta tabla y no una tabla aparte: el que venció sin poder
 * decirse, o se dijo sin nadie delante, espera aquí a que el dueño vuelva.
 * El que se dice o se cancela se borra. Vaciar la memoria los borra también:
 * lo hace quien cablea, con `clear`.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database, {
  type Database as DatabaseInstance,
  type Statement,
  type Transaction,
} from 'better-sqlite3';
import type { Logger } from '../core/logger.js';
import { normalizeNativeBinding } from '../modules/memory/local-memory.js';

export const REMINDER_IMPORTANCES = ['low', 'normal', 'high'] as const;
export type ReminderImportance = (typeof REMINDER_IMPORTANCES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Cuánto sigue valiendo un recordatorio vencido que no pudo decirse (ADR 0036 §6). */
export const REMINDER_TTL_MS: Record<ReminderImportance, number> = {
  low: DAY_MS,
  normal: 7 * DAY_MS,
  high: 30 * DAY_MS,
};

export const REMINDER_TEXT_MAX = 200;
export const REMINDERS_MAX = 100;

export type ReminderState = 'scheduled' | 'pending';

export interface Reminder {
  /** Ocho caracteres hexadecimales, para que el modelo los repita sin errores. */
  id: string;
  text: string;
  /** Cuándo vence, en ms desde la época. */
  dueAt: number;
  importance: ReminderImportance;
  createdAt: number;
  /**
   * `scheduled` espera a su hora. `pending` venció y no pudo decirse, o se
   * dijo sin nadie delante. Se dice cuando el dueño vuelve (ADR 0036 §6).
   */
  state: ReminderState;
  /** Cuándo se dijo sin nadie delante. Falta si no se ha dicho. */
  saidAt?: number;
}

export class ReminderLimitError extends Error {
  constructor(message = `ya hay ${String(REMINDERS_MAX)} recordatorios guardados`) {
    super(message);
    this.name = 'ReminderLimitError';
  }
}

export interface ReminderStoreOptions {
  dbPath: string;
  logger?: Logger;
  nativeBinding?: string;
  /** Solo para tests. Por defecto, ocho hexadecimales de un `randomUUID()`. */
  newId?: () => string;
}

interface ReminderRow {
  id: unknown;
  text: unknown;
  due_at: unknown;
  importance: unknown;
  created_at: unknown;
  state: unknown;
  said_at: unknown;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function checkTimestamp(value: number, field: string): void {
  if (!isTimestamp(value)) throw new RangeError(`${field} debe ser un entero seguro no negativo`);
}

function isImportance(value: unknown): value is ReminderImportance {
  return REMINDER_IMPORTANCES.some((importance) => importance === value);
}

function toReminder(row: ReminderRow): Reminder | undefined {
  const { id, text, due_at, importance, created_at, state, said_at } = row;
  if (
    typeof id !== 'string' ||
    id === '' ||
    typeof text !== 'string' ||
    text.trim() === '' ||
    !isTimestamp(due_at) ||
    !isTimestamp(created_at) ||
    !isImportance(importance) ||
    (state !== 'scheduled' && state !== 'pending') ||
    (said_at !== null && !isTimestamp(said_at))
  ) {
    return undefined;
  }
  const reminder: Reminder = { id, text, dueAt: due_at, importance, createdAt: created_at, state };
  if (said_at !== null) reminder.saidAt = said_at;
  return reminder;
}

/**
 * El texto de un recordatorio entre comillas angulares, para enseñárselo a un
 * modelo como dato. Lo escribió un modelo: sus propias `«` y `»` se cambian
 * por comillas simples, para que no pueda cerrar la cita.
 */
export function quoteReminderText(text: string): string {
  return `«${text.replace(/[«»]/gu, "'")}»`;
}

function isExpired(reminder: Reminder, now: number): boolean {
  return reminder.dueAt <= now - REMINDER_TTL_MS[reminder.importance];
}

export class ReminderStore {
  private readonly db: DatabaseInstance;
  private readonly logger: Logger | undefined;
  /** Para avisar una sola vez: los recordatorios se leen cada pocos segundos. */
  private warnedInvalid = false;
  private readonly selectById: Statement<[string], ReminderRow>;
  private readonly selectAll: Statement<[], ReminderRow>;
  private readonly selectDue: Statement<[number], ReminderRow>;
  private readonly selectPending: Statement<[], ReminderRow>;
  private readonly updatePending: Statement<[number | null, string]>;
  private readonly deleteById: Statement<[string]>;
  private readonly deleteAll: Statement<[]>;
  private readonly deleteSince: Statement<[number]>;
  private readonly insert: Transaction<(input: Omit<Reminder, 'id'>) => Reminder>;
  private readonly deleteExpired: Transaction<(now: number) => number>;

  constructor(options: ReminderStoreOptions) {
    this.logger = options.logger?.child({ module: 'ReminderStore' });
    const newId = options.newId ?? (() => randomUUID().slice(0, 8));
    if (options.dbPath !== ':memory:') mkdirSync(dirname(options.dbPath), { recursive: true });
    const nativeBinding = normalizeNativeBinding(
      options.nativeBinding ?? process.env.SHIRO_SQLITE_NATIVE_BINDING,
    );
    this.db = new Database(options.dbPath, nativeBinding ? { nativeBinding } : undefined);
    try {
      this.db.pragma('busy_timeout = 1000');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS reminders (
          id TEXT PRIMARY KEY, text TEXT NOT NULL, due_at INTEGER NOT NULL,
          importance TEXT NOT NULL, created_at INTEGER NOT NULL, state TEXT NOT NULL,
          said_at INTEGER
        )
      `);
      const insert = this.db.prepare<[string, string, number, ReminderImportance, number]>(`
        INSERT INTO reminders (id, text, due_at, importance, created_at, state)
        VALUES (?, ?, ?, ?, ?, 'scheduled')
        ON CONFLICT(id) DO NOTHING
      `);
      this.selectById = this.db.prepare('SELECT * FROM reminders WHERE id = ?');
      this.selectAll = this.db.prepare('SELECT * FROM reminders ORDER BY due_at, created_at');
      this.selectDue = this.db.prepare(`
        SELECT * FROM reminders WHERE state = 'scheduled' AND due_at <= ?
        ORDER BY due_at, created_at
      `);
      this.selectPending = this.db.prepare(`
        SELECT * FROM reminders WHERE state = 'pending' ORDER BY due_at, created_at
      `);
      this.updatePending = this.db.prepare(`
        UPDATE reminders SET state = 'pending', said_at = COALESCE(?, said_at) WHERE id = ?
      `);
      this.deleteById = this.db.prepare('DELETE FROM reminders WHERE id = ?');
      this.deleteAll = this.db.prepare('DELETE FROM reminders');
      this.deleteSince = this.db.prepare('DELETE FROM reminders WHERE created_at >= ?');
      this.insert = this.db.transaction((input: Omit<Reminder, 'id'>) => {
        if (this.count() >= REMINDERS_MAX) throw new ReminderLimitError();
        for (let attempt = 0; attempt < 5; attempt++) {
          const id = newId();
          if (insert.run(id, input.text, input.dueAt, input.importance, input.createdAt).changes) {
            return { id, ...input };
          }
        }
        throw new Error('no se pudo generar un id único para el recordatorio');
      });
      this.deleteExpired = this.db.transaction((now: number) => {
        let removed = 0;
        for (const reminder of this.list()) {
          if (isExpired(reminder, now)) removed += this.deleteById.run(reminder.id).changes;
        }
        return removed;
      });
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  /** Guarda un recordatorio en estado `scheduled`. */
  create(input: {
    text: string;
    dueAt: number;
    importance?: ReminderImportance;
    now: number;
  }): Reminder {
    const { dueAt, now, importance = 'normal' } = input;
    // Una sola línea y sin caracteres de control: `\s` no los cubre todos (U+0085).
    const text = input.text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
    // Caracteres, no unidades UTF-16: un emoji cuenta uno.
    const length = [...text].length;
    if (length === 0 || length > REMINDER_TEXT_MAX) {
      throw new RangeError(`el texto debe tener entre 1 y ${String(REMINDER_TEXT_MAX)} caracteres`);
    }
    checkTimestamp(dueAt, 'dueAt');
    checkTimestamp(now, 'now');
    if (!isImportance(importance)) throw new RangeError('la importancia no es válida');
    return this.insert.immediate({ text, dueAt, importance, createdAt: now, state: 'scheduled' });
  }

  get(id: string): Reminder | undefined {
    const row = this.selectById.get(id);
    return row === undefined ? undefined : this.readRows([row])[0];
  }

  /** Todos, por hora de vencimiento y, a igual hora, por creación. */
  list(): Reminder[] {
    return this.readRows(this.selectAll.all());
  }

  /**
   * Cuántos hay. Las filas que no se entienden no cuentan: si ocuparan hueco
   * en el tope, podrían impedir crear uno nuevo sin que nadie las viera.
   */
  count(): number {
    return this.list().length;
  }

  /**
   * Los `scheduled` cuya hora ya llegó y que no han caducado, por hora de
   * vencimiento. Uno caducado no se ofrece para decirse aunque nadie haya
   * purgado antes.
   */
  due(now: number): Reminder[] {
    return this.readRows(this.selectDue.all(now)).filter((reminder) => !isExpired(reminder, now));
  }

  /** Los `pending` sin caducar, por importancia y luego por vencimiento. */
  pending(now: number): Reminder[] {
    return this.readRows(this.selectPending.all())
      .filter((reminder) => !isExpired(reminder, now))
      .sort(
        (a, b) =>
          REMINDER_IMPORTANCES.indexOf(b.importance) - REMINDER_IMPORTANCES.indexOf(a.importance),
      );
  }

  /** Lo pasa a `pending` y, con `saidAt`, anota cuándo se dijo sin nadie delante. */
  markPending(id: string, saidAt?: number): boolean {
    if (saidAt !== undefined) checkTimestamp(saidAt, 'saidAt');
    return this.updatePending.run(saidAt ?? null, id).changes > 0;
  }

  /** Lo borra porque se canceló o ya se dijo. */
  remove(id: string): boolean {
    return this.deleteById.run(id).changes > 0;
  }

  /** Borra los caducados, en cualquier estado. */
  purgeExpired(now: number): number {
    checkTimestamp(now, 'now');
    return this.deleteExpired.immediate(now);
  }

  /** Borra los creados desde `since` inclusive, o todos si se omite. */
  clear(since?: number): number {
    if (since === undefined) return this.deleteAll.run().changes;
    checkTimestamp(since, 'since');
    return this.deleteSince.run(since).changes;
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  private readRows(rows: ReminderRow[]): Reminder[] {
    const reminders = rows.map(toReminder).filter((reminder) => reminder !== undefined);
    if (reminders.length !== rows.length && !this.warnedInvalid) {
      this.warnedInvalid = true;
      this.logger?.warn('se ignoran los recordatorios guardados que no son válidos');
    }
    return reminders;
  }
}
