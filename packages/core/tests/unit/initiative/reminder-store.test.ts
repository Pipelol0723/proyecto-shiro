import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { Logger } from '../../../src/core/logger.js';
import { SCHEMA_VERSION } from '../../../src/modules/memory/local-memory.js';
import {
  LocalMemory,
  REMINDERS_MAX,
  REMINDER_TEXT_MAX,
  REMINDER_TTL_MS,
  ReminderLimitError,
  ReminderStore,
  quoteReminderText,
  type ReminderImportance,
  type ReminderStoreOptions,
} from '../../../src/node.js';

type OnTestFinished = (cleanup: () => void) => void;

const input = { text: 'regar las plantas', dueAt: 100, now: 10 };
const day = 24 * 60 * 60 * 1000;

function openStore(onTestFinished: OnTestFinished, options?: Partial<ReminderStoreOptions>) {
  const store = new ReminderStore({ dbPath: ':memory:', ...options });
  onTestFinished(() => store.close());
  return store;
}

function filePath(onTestFinished: OnTestFinished): string {
  const directory = mkdtempSync(join(tmpdir(), 'shiro-reminders-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'data', 'memory.db');
}

it('crea, lee y borra un recordatorio con un id corto', ({ onTestFinished }) => {
  const store = openStore(onTestFinished);
  expect(store.count()).toBe(0);
  const reminder = store.create(input);
  expect(reminder.id).toMatch(/^[a-f0-9]{8}$/u);
  expect(reminder).toStrictEqual({
    id: reminder.id,
    text: input.text,
    dueAt: input.dueAt,
    importance: 'normal',
    createdAt: input.now,
    state: 'scheduled',
  });
  expect(store.get(reminder.id)).toStrictEqual(reminder);
  expect(store.list()).toStrictEqual([reminder]);
  expect(store.count()).toBe(1);
  expect(store.remove(reminder.id)).toBe(true);
  expect(store.remove(reminder.id)).toBe(false);
  expect(store.get(reminder.id)).toBeUndefined();
});

it('normaliza el texto antes de comprobar sus límites', ({ onTestFinished }) => {
  const store = openStore(onTestFinished);
  expect(store.create({ ...input, text: '  regar \tlas\r\n plantas  ' }).text).toBe(input.text);
  const maxText = 'x'.repeat(REMINDER_TEXT_MAX);
  expect(store.create({ ...input, text: ` \t${maxText} \n` }).text).toBe(maxText);
  expect(() => store.create({ ...input, text: `${maxText}x` })).toThrow(RangeError);
  expect(() => store.create({ ...input, text: ' \t\n ' })).toThrow(RangeError);
  expect(store.count()).toBe(2);
});

it('deja el texto en una línea y sin caracteres de control', ({ onTestFinished }) => {
  const store = openStore(onTestFinished);
  // U+0085 es un salto de línea que \s no reconoce; U+0000 y U+001B son de control.
  const text = 'sacar\u0085la\u0000 \u001bpizza\u2028del horno';
  expect(store.create({ ...input, text }).text).toBe('sacar la pizza del horno');
});

it('cita el texto sin dejar que cierre las comillas', () => {
  expect(quoteReminderText('regar las plantas')).toBe('«regar las plantas»');
  expect(quoteReminderText('decir «hola» · pendiente')).toBe("«decir 'hola' · pendiente»");
});

it('cuenta caracteres, no unidades UTF-16: un emoji ocupa uno', ({ onTestFinished }) => {
  const store = openStore(onTestFinished);
  const maxText = '😀'.repeat(REMINDER_TEXT_MAX);
  expect(store.create({ ...input, text: maxText }).text).toBe(maxText);
  expect(() => store.create({ ...input, text: `${maxText}😀` })).toThrow(RangeError);
});

for (const value of [-1, 1.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  it(`rechaza el tiempo no válido ${String(value)} antes de modificar los recordatorios`, ({
    onTestFinished,
  }) => {
    const store = openStore(onTestFinished);
    const reminder = store.create(input);
    expect(() => store.create({ ...input, dueAt: value })).toThrow(RangeError);
    expect(() => store.create({ ...input, now: value })).toThrow(RangeError);
    expect(() => store.markPending(reminder.id, value)).toThrow(RangeError);
    expect(() => store.clear(value)).toThrow(RangeError);
    expect(() => store.purgeExpired(value)).toThrow(RangeError);
    expect(store.list()).toStrictEqual([reminder]);
  });
}

it('rechaza una importancia desconocida', ({ onTestFinished }) => {
  const store = openStore(onTestFinished);
  expect(() => store.create({ ...input, importance: 'urgent' as ReminderImportance })).toThrow(
    RangeError,
  );
  expect(store.count()).toBe(0);
});

it('admite hasta el tope y libera un hueco al borrar', ({ onTestFinished }) => {
  let nextId = 0;
  const store = openStore(onTestFinished, {
    newId: () => (nextId++).toString(16).padStart(8, '0'),
  });
  const first = store.create(input);
  for (let i = 1; i < REMINDERS_MAX; i++) store.create(input);
  expect(store.count()).toBe(REMINDERS_MAX);
  expect(() => store.create(input)).toThrow(ReminderLimitError);
  store.remove(first.id);
  expect(() => store.create(input)).not.toThrow();
  expect(store.count()).toBe(REMINDERS_MAX);
});

it('ordena por vencimiento y luego por creación, y solo devuelve programados en due', ({
  onTestFinished,
}) => {
  const store = openStore(onTestFinished);
  const later = store.create({ ...input, dueAt: 101 });
  const newer = store.create({ ...input, now: 20 });
  const older = store.create(input);
  const pending = store.create({ ...input, dueAt: 99 });
  store.markPending(pending.id);
  expect(store.list().map((reminder) => reminder.id)).toEqual([
    pending.id,
    older.id,
    newer.id,
    later.id,
  ]);
  expect(store.due(99)).toEqual([]);
  expect(store.due(100)).toStrictEqual([older, newer]);
  // `later` se creó antes que `newer`: manda la hora, no la creación.
  expect(store.due(101)).toStrictEqual([older, newer, later]);
  expect(store.pending(100)).toStrictEqual([{ ...pending, state: 'pending' }]);
});

it('marca pendientes con y sin hora y conserva la hora ya anotada', ({ onTestFinished }) => {
  const store = openStore(onTestFinished);
  const reminder = store.create(input);
  expect(store.markPending('ffffffff')).toBe(false);
  expect(store.markPending(reminder.id)).toBe(true);
  expect(store.get(reminder.id)).toStrictEqual({ ...reminder, state: 'pending' });
  expect(store.markPending(reminder.id, 0)).toBe(true);
  expect(store.markPending(reminder.id)).toBe(true);
  expect(store.get(reminder.id)).toStrictEqual({ ...reminder, state: 'pending', saidAt: 0 });
});

it('ordena los pendientes por importancia y luego por vencimiento', ({ onTestFinished }) => {
  const store = openStore(onTestFinished);
  const low = store.create({ ...input, importance: 'low', dueAt: 20 });
  const lateHigh = store.create({ ...input, importance: 'high', dueAt: 90 });
  const normal = store.create({ ...input, dueAt: 30 });
  const earlyHigh = store.create({ ...input, importance: 'high', dueAt: 70 });
  for (const reminder of [low, lateHigh, normal, earlyHigh]) store.markPending(reminder.id);
  expect(store.pending(100).map((reminder) => reminder.id)).toEqual([
    earlyHigh.id,
    lateHigh.id,
    normal.id,
    low.id,
  ]);
});

for (const [importance, ttl] of [
  ['low', day],
  ['normal', 7 * day],
  ['high', 30 * day],
] as const) {
  it(`caduca la importancia ${importance} justo en su plazo y en cualquier estado`, ({
    onTestFinished,
  }) => {
    const store = openStore(onTestFinished);
    const scheduled = store.create({ ...input, importance });
    const pending = store.create({ ...input, importance });
    store.markPending(pending.id, input.dueAt + 1);
    const expiresAt = input.dueAt + ttl;
    expect(REMINDER_TTL_MS[importance]).toBe(ttl);
    expect(store.pending(expiresAt - 1)).toHaveLength(1);
    expect(store.due(expiresAt - 1)).toStrictEqual([scheduled]);
    expect(store.purgeExpired(expiresAt - 1)).toBe(0);
    expect(store.pending(expiresAt)).toEqual([]);
    // Aunque nadie purgue antes, uno caducado no se ofrece para decirse.
    expect(store.due(expiresAt)).toEqual([]);
    expect(store.count()).toBe(2);
    expect(store.purgeExpired(expiresAt)).toBe(2);
    expect(store.get(scheduled.id)).toBeUndefined();
    expect(store.purgeExpired(expiresAt)).toBe(0);
  });
}

it('borra por fecha de creación inclusive o borra todos', ({ onTestFinished }) => {
  const store = openStore(onTestFinished);
  const older = store.create({ ...input, now: 9 });
  const boundary = store.create(input);
  store.markPending(boundary.id);
  store.create({ ...input, now: 11 });
  expect(store.clear(10)).toBe(2);
  expect(store.list()).toStrictEqual([older]);
  expect(store.clear()).toBe(1);
  expect(store.clear()).toBe(0);
});

it('conserva los recordatorios y la memoria al reabrir ambas conexiones', ({ onTestFinished }) => {
  const dbPath = filePath(onTestFinished);
  const store = openStore(onTestFinished, { dbPath });
  const memory = new LocalMemory({ dbPath });
  onTestFinished(() => memory.close());
  const entry = {
    id: '1',
    role: 'user' as const,
    text: 'hola',
    userId: 'owner',
    timestamp: '2026-12-07T12:00:00.000Z',
  };
  memory.save(entry);
  const reminder = store.create(input);
  store.markPending(reminder.id, 110);
  store.close();
  store.close();
  memory.close();

  // El almacén solo: sin `LocalMemory` detrás que pueda reponer la versión.
  new ReminderStore({ dbPath }).close();
  const raw = new Database(dbPath, { readonly: true });
  try {
    expect(raw.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
  } finally {
    raw.close();
  }

  const reopenedMemory = new LocalMemory({ dbPath });
  onTestFinished(() => reopenedMemory.close());
  const reopenedStore = openStore(onTestFinished, { dbPath });
  expect(reopenedStore.list()).toStrictEqual([{ ...reminder, state: 'pending', saidAt: 110 }]);
  expect(reopenedMemory.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(reopenedMemory.getRecent(entry.userId, 1)).toStrictEqual([entry]);
});

it('ignora las filas inválidas, avisa una sola vez y las conserva', ({ onTestFinished }) => {
  const dbPath = filePath(onTestFinished);
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  onTestFinished(() => {
    warn.mockRestore();
  });
  const store = openStore(onTestFinished, { dbPath, logger: new Logger('error') });
  const valid = store.create(input);
  const db = new Database(dbPath);
  try {
    db.exec(`
      INSERT INTO reminders VALUES
        ('00000001', 'texto', 10, 'urgent', 10, 'scheduled', NULL),
        ('00000002', 'texto', 10, 'low', 10, 'unknown', NULL),
        ('00000003', 'texto', -1, 'low', 10, 'scheduled', NULL),
        ('00000004', 'texto', 10, 'low', 1.5, 'scheduled', NULL),
        ('00000005', 'texto', 10, 'low', 10, 'pending', 'ayer'),
        ('', 'texto', 10, 'low', 10, 'scheduled', NULL),
        ('00000006', '   ', 10, 'low', 10, 'scheduled', NULL);
    `);
    expect(store.get('00000001')).toBeUndefined();
    expect(store.list()).toStrictEqual([valid]);
    expect(store.due(input.dueAt)).toStrictEqual([valid]);
    expect(store.pending(input.dueAt)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.purgeExpired(30 * day)).toBe(1);
    expect(store.count()).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM reminders').get()).toStrictEqual({ n: 7 });
  } finally {
    db.close();
  }
});

it('las filas inválidas no ocupan hueco en el tope', ({ onTestFinished }) => {
  const dbPath = filePath(onTestFinished);
  const store = openStore(onTestFinished, { dbPath });
  const db = new Database(dbPath);
  try {
    const insert = db.prepare(
      "INSERT INTO reminders VALUES (?, 'texto', 10, 'urgent', 10, 'scheduled', NULL)",
    );
    for (let i = 0; i < REMINDERS_MAX; i++) insert.run(`x${String(i)}`);
  } finally {
    db.close();
  }
  expect(store.count()).toBe(0);
  expect(() => store.create(input)).not.toThrow();
  expect(store.count()).toBe(1);
});

it('prueba otro id si el primero choca', ({ onTestFinished }) => {
  const newId = vi
    .fn(() => '00000002')
    .mockReturnValueOnce('00000001')
    .mockReturnValueOnce('00000001');
  const store = openStore(onTestFinished, { newId });
  expect(store.create(input).id).toBe('00000001');
  expect(store.create(input).id).toBe('00000002');
  expect(newId).toHaveBeenCalledTimes(3);
});

it('abandona tras cinco ids repetidos y conserva el recordatorio original', ({
  onTestFinished,
}) => {
  const newId = vi.fn(() => '00000001');
  const store = openStore(onTestFinished, { newId });
  const original = store.create(input);
  newId.mockClear();
  expect(() => store.create({ ...input, text: 'otro texto' })).toThrow('id único');
  expect(newId).toHaveBeenCalledTimes(5);
  expect(store.list()).toStrictEqual([original]);
});
