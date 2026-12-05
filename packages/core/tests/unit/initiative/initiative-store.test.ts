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

it('comparte el SQLite con la memoria y conserva el nivel al reabrir tras borrarla', ({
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
  expect(memory.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(memory.getRecent(entry.userId, 1)).toEqual([entry]);
  store.close();
  memory.clear(entry.userId);
  expect(memory.getRecent(entry.userId, 1)).toEqual([]);
  const reopened = new InitiativeStore({ dbPath });
  onTestFinished(() => reopened.close());
  expect(reopened.getLevel()).toBe('normal');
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
