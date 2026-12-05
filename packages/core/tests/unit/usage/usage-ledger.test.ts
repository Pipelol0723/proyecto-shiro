import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { Logger } from '../../../src/core/logger.js';
import { LocalMemory, SCHEMA_VERSION } from '../../../src/modules/memory/local-memory.js';
import { UsageLedger, type UsageLedgerOptions } from '../../../src/node.js';

const llm = { provider: 'anthropic', model: 'a', inputTokens: 10, outputTokens: 2 };
const tts = { provider: 'gemini', characters: 5, seconds: 1.25 };
const cost = { usd: 0.25, priced: true };
const connections: (UsageLedger | LocalMemory)[] = [];
let directory: string | undefined;

function open(options: Partial<UsageLedgerOptions> = {}): UsageLedger {
  const ledger = new UsageLedger({
    dbPath: ':memory:',
    now: () => new Date(2026, 11, 1),
    ...options,
  });
  connections.push(ledger);
  return ledger;
}

function filePath(): string {
  directory = mkdtempSync(join(tmpdir(), 'shiro-usage-'));
  return join(directory, 'data', 'memory.db');
}

afterEach(() => {
  for (const db of connections.splice(0).reverse()) db.close();
  if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

it('acumula por origen, tipo, proveedor y modelo y ordena las filas', () => {
  const ledger = open();
  expect(ledger.monthSummary().usd).toEqual({ user: 0, shiro: 0, system: 0 });
  ledger.recordTTS('user', tts, cost);
  ledger.recordLLM('user', { ...llm, model: 'b' }, cost);
  ledger.recordLLM('user', { ...llm, provider: 'other' }, cost);
  ledger.recordLLM('user', llm, cost);
  ledger.recordLLM('shiro', llm, cost);
  ledger.recordLLM('user', llm, cost);
  ledger.recordTTS('user', tts, cost);
  ledger.recordLLM('shiro', llm, { usd: 1, priced: false });

  const { usd, unpricedCalls, rows } = ledger.monthSummary();
  expect(usd).toEqual({ user: 1.5, shiro: 0.25, system: 0 });
  expect(unpricedCalls).toBe(1);
  expect(
    rows.map(({ origin, kind, provider, model, calls }) => [origin, kind, provider, model, calls]),
  ).toEqual([
    ['shiro', 'llm', 'anthropic', 'a', 2],
    ['user', 'llm', 'anthropic', 'a', 2],
    ['user', 'llm', 'anthropic', 'b', 1],
    ['user', 'llm', 'other', 'a', 1],
    ['user', 'tts', 'gemini', '', 2],
  ]);
  expect(rows[0]).toMatchObject({ unpricedCalls: 1, usd: 0.25 });
  expect(rows[1]).toMatchObject({ inputTokens: 20, outputTokens: 4, usd: 0.5 });
  expect(rows[4]).toMatchObject({ characters: 10, seconds: 2.5, usd: 0.5 });
});

it('usa el mes local al anotar y permite consultar meses anteriores', () => {
  let date = new Date(2026, 10, 30, 23, 59);
  const ledger = open({ now: () => date });
  ledger.recordLLM('user', llm, cost);
  date = new Date(2026, 11, 1);
  ledger.recordLLM('shiro', llm, cost);
  expect(ledger.monthSummary()).toMatchObject({ month: '2026-12', rows: [{ origin: 'shiro' }] });
  expect(ledger.monthSummary('2026-11')).toMatchObject({
    month: '2026-11',
    rows: [{ origin: 'user' }],
  });
});

it.each([-1, NaN, Infinity, -Infinity, 1.6])('normaliza los recuentos de valor %s', (value) => {
  const ledger = open();
  const units = value === 1.6 ? 2 : 0;
  ledger.recordLLM('system', { ...llm, inputTokens: value, outputTokens: value }, cost);
  ledger.recordTTS('system', { ...tts, characters: value, seconds: value }, cost);
  expect(ledger.monthSummary().rows).toMatchObject([
    { inputTokens: units, outputTokens: units, characters: 0, seconds: 0 },
    { inputTokens: 0, outputTokens: 0, characters: units, seconds: value === 1.6 ? value : 0 },
  ]);
});

it('comparte el archivo con LocalMemory y conserva el gasto al reabrirlo', () => {
  const dbPath = filePath();
  const ledger = open({ dbPath });
  const memory = new LocalMemory({ dbPath });
  connections.push(memory);
  const entry = {
    id: '1',
    role: 'user' as const,
    text: 'hola',
    userId: 'owner',
    timestamp: '2026-11-30T12:00:00.000Z',
  };
  memory.save(entry);
  ledger.recordLLM('user', llm, cost);
  expect(memory.schemaVersion()).toBe(SCHEMA_VERSION);
  expect(memory.getRecent(entry.userId, 1)).toEqual([entry]);
  const summary = ledger.monthSummary();
  expect(summary.rows).toMatchObject([{ calls: 1, usd: 0.25 }]);
  ledger.close();
  memory.clear(entry.userId);
  expect(open({ dbPath }).monthSummary(summary.month)).toEqual(summary);
});

it('avisa una vez por los fallos tras cerrar y no guarda esas llamadas', () => {
  const dbPath = filePath();
  const logger = new Logger();
  const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {
    throw new Error('fallo del logger');
  });
  const ledger = open({ dbPath, logger });
  ledger.close();
  ledger.close();
  ledger.recordLLM('user', llm, cost);
  ledger.recordTTS('shiro', tts, cost);
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
  expect(open({ dbPath }).monthSummary()).toMatchObject({ complete: true, rows: [] });
});

it('marca el resumen como incompleto aunque una anotación posterior se guarde', () => {
  let date = new Date(NaN);
  const ledger = open({ now: () => date });
  ledger.recordLLM('user', llm, cost);
  date = new Date(2026, 11, 1);
  ledger.recordLLM('user', llm, cost);
  expect(ledger.monthSummary()).toMatchObject({ complete: false, rows: [{ calls: 1 }] });
  expect(() => ledger.monthSummary('2026-13x')).toThrow('AAAA-MM');
});
