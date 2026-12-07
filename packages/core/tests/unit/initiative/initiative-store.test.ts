import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { Logger } from '../../../src/core/logger.js';
import { SCHEMA_VERSION } from '../../../src/modules/memory/local-memory.js';
import { InitiativeStore, LocalMemory } from '../../../src/node.js';

function filePath(onTestFinished: (cleanup: () => void) => void): string {
  const directory = mkdtempSync(join(tmpdir(), 'shiro-initiative-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'data', 'memory.db');
}

it('empieza sin nivel y cada elección sustituye a la anterior', ({ onTestFinished }) => {
  const store = new InitiativeStore({ dbPath: ':memory:' });
  onTestFinished(() => store.close());
  expect(store.getLevel()).toBeUndefined();
  store.setLevel('low');
  expect(store.getLevel()).toBe('low');
  store.setLevel('off');
  expect(store.getLevel()).toBe('off');
});

it('empieza sin intentos ni turnos sin respuesta y sustituye cada cuenta por separado', ({
  onTestFinished,
}) => {
  const store = new InitiativeStore({ dbPath: ':memory:' });
  onTestFinished(() => store.close());
  expect(store.getPacing()).toStrictEqual({ unanswered: 0 });
  store.recordAttemptEnd(100);
  store.setUnanswered(1);
  expect(store.getPacing()).toStrictEqual({ lastAttemptEndedAt: 100, unanswered: 1 });
  store.recordAttemptEnd(200);
  expect(store.getPacing()).toStrictEqual({ lastAttemptEndedAt: 200, unanswered: 1 });
  store.setUnanswered(0);
  expect(store.getPacing()).toStrictEqual({ lastAttemptEndedAt: 200, unanswered: 0 });
});

it('guarda el nivel y las cuentas de forma independiente', ({ onTestFinished }) => {
  const store = new InitiativeStore({ dbPath: ':memory:' });
  onTestFinished(() => store.close());
  store.setLevel('high');
  store.recordAttemptEnd(0);
  store.setUnanswered(2);
  expect(store.getLevel()).toBe('high');
  store.setLevel('off');
  expect(store.getPacing()).toStrictEqual({ lastAttemptEndedAt: 0, unanswered: 2 });
});

it('conserva el nivel y las cuentas al reabrir el SQLite tras borrar la memoria', ({
  onTestFinished,
}) => {
  const dbPath = filePath(onTestFinished);
  const store = new InitiativeStore({ dbPath });
  onTestFinished(() => store.close());
  const memory = new LocalMemory({ dbPath });
  onTestFinished(() => memory.close());
  const entry = {
    id: '1',
    role: 'user' as const,
    text: 'hola',
    userId: 'owner',
    timestamp: '2026-11-30T12:00:00.000Z',
  };
  memory.save(entry);
  store.setLevel('normal');
  store.recordAttemptEnd(100);
  store.setUnanswered(2);
  expect(memory.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(memory.getRecent(entry.userId, 1)).toEqual([entry]);
  store.close();
  memory.clear(entry.userId);
  expect(memory.getRecent(entry.userId, 1)).toEqual([]);
  const reopened = new InitiativeStore({ dbPath });
  onTestFinished(() => reopened.close());
  expect(reopened.getLevel()).toBe('normal');
  expect(reopened.getPacing()).toStrictEqual({ lastAttemptEndedAt: 100, unanswered: 2 });
});

it('avisa e ignora un nivel guardado que no reconoce', ({ onTestFinished }) => {
  const dbPath = filePath(onTestFinished);
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  onTestFinished(() => {
    warn.mockRestore();
  });
  const store = new InitiativeStore({ dbPath, logger: new Logger('error') });
  onTestFinished(() => store.close());
  const db = new Database(dbPath);
  try {
    db.exec("INSERT INTO initiative_settings (key, value) VALUES ('level', 'unknown')");
  } finally {
    db.close();
  }
  expect(store.getLevel()).toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
});

it('avisa e ignora cada cuenta guardada que no es válida', ({ onTestFinished }) => {
  const dbPath = filePath(onTestFinished);
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  onTestFinished(() => {
    warn.mockRestore();
  });
  const store = new InitiativeStore({ dbPath, logger: new Logger('error') });
  onTestFinished(() => store.close());
  const db = new Database(dbPath);
  try {
    db.exec("INSERT INTO initiative_pacing (key, value) VALUES ('last_attempt_ended_at', -5)");
    store.setUnanswered(2);
    expect(store.getPacing()).toStrictEqual({ unanswered: 2 });
    expect(warn).toHaveBeenCalledTimes(1);

    store.recordAttemptEnd(100);
    db.exec("UPDATE initiative_pacing SET value = 'mucho' WHERE key = 'unanswered'");
    expect(store.getPacing()).toStrictEqual({ lastAttemptEndedAt: 100, unanswered: 0 });
    expect(warn).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

for (const value of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
  it(`rechaza ${value} al guardar una cuenta y conserva los valores anteriores`, ({
    onTestFinished,
  }) => {
    const store = new InitiativeStore({ dbPath: ':memory:' });
    onTestFinished(() => store.close());
    store.recordAttemptEnd(100);
    store.setUnanswered(2);
    expect(() => store.recordAttemptEnd(value)).toThrow(RangeError);
    expect(() => store.setUnanswered(value)).toThrow(RangeError);
    expect(store.getPacing()).toStrictEqual({ lastAttemptEndedAt: 100, unanswered: 2 });
  });
}
