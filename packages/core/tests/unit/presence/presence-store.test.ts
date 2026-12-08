import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { SCHEMA_VERSION } from '../../../src/modules/memory/local-memory.js';
import { LocalMemory, PresenceStore } from '../../../src/node.js';

function filePath(onTestFinished: (cleanup: () => void) => void): string {
  const directory = mkdtempSync(join(tmpdir(), 'shiro-presence-'));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'data', 'memory.db');
}

it('empieza sin modo y cada elección sustituye a la anterior', ({ onTestFinished }) => {
  const store = new PresenceStore({ dbPath: ':memory:' });
  onTestFinished(() => store.close());
  expect(store.getActivity()).toBeUndefined();
  store.setActivity('streaming');
  expect(store.getActivity()).toBe('streaming');
  store.setActivity('none');
  expect(store.getActivity()).toBe('none');
});

it('conserva el modo al reabrir el archivo, también tras vaciar la memoria', ({
  onTestFinished,
}) => {
  const dbPath = filePath(onTestFinished);
  const store = new PresenceStore({ dbPath });
  store.setActivity('streaming');
  store.close();
  const memory = new LocalMemory({ dbPath });
  onTestFinished(() => memory.close());
  memory.clearAll();

  const reopened = new PresenceStore({ dbPath });
  onTestFinished(() => reopened.close());
  expect(reopened.getActivity()).toBe('streaming');
  expect(memory.schemaVersion()).toBe(SCHEMA_VERSION);
});

it('lanza si lo guardado no es un modo, en vez de darlo por quitado', ({ onTestFinished }) => {
  const dbPath = filePath(onTestFinished);
  const store = new PresenceStore({ dbPath });
  onTestFinished(() => store.close());
  const raw = new Database(dbPath);
  raw.prepare("INSERT INTO presence_state (key, value) VALUES ('activity', 'en-vivo')").run();
  raw.close();

  expect(() => store.getActivity()).toThrow('no es válido');
});
