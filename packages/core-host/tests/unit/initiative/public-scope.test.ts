/**
 * Los turnos que empieza Shiro y el ámbito (ADR 0036 §6, ADR 0037 §3 y §6).
 *
 * Con un modo público puesto no se abre ninguno: lo espontáneo calla y los
 * avisos esperan. Si aun así un turno nace público, no dice nada. Y uno
 * privado que llevó memoria pública en su contexto guarda su texto marcado,
 * para que el repaso de los apuntes se lo salte.
 */

import {
  EventBus,
  type EventMap,
  type ITTSModule,
  type MemoryEntry,
  type MemoryScope,
  type RecentOptions,
} from '@proyecto-shiro/core';
import type { Reminder } from '@proyecto-shiro/core/node';
import { describe, expect, it, vi } from 'vitest';
import { createOwnTurn } from '../../../src/initiative/own-turn.js';
import { createReminderTurn } from '../../../src/initiative/reminder-turn.js';
import { createPrivateMemoryView, type MemoryStore } from '../../../src/memory/memory-views.js';
import { createTurnQueue } from '../../../src/pipeline/turn-queue.js';
import { makeFakeLLM, makeFakeMemory, makeLogger } from '../../helpers/pipeline-fakes.js';

function makeStore(seed: readonly MemoryEntry[] = []) {
  const memory = makeFakeMemory();
  memory.saved.push(...seed);
  return {
    saved: memory.saved,
    save: (entry: MemoryEntry) => memory.save(entry),
    getRecent: (userId: string, limit: number, options?: RecentOptions) =>
      memory.getRecent(userId, limit, options),
    countSince: () => memory.saved.length,
  } satisfies MemoryStore & { saved: MemoryEntry[] };
}

const saidOnStream: MemoryEntry = {
  id: 'directo',
  role: 'user',
  text: 'esto se dijo en directo',
  timestamp: '2026-12-03T12:00:00.000Z',
  userId: 'u1',
};

const pizza: Reminder = {
  id: 'pizza',
  text: 'sacar la pizza',
  dueAt: Date.parse('2026-12-07T17:00:00Z'),
  createdAt: 0,
  importance: 'normal',
  state: 'scheduled',
};
const request = { reminders: [pizza], muted: false, stillWanted: () => true };

function setup(options: { scope?: MemoryScope; publicSeed?: readonly MemoryEntry[] } = {}) {
  const logger = makeLogger();
  const bus = new EventBus<EventMap>({ logger });
  const turns = createTurnQueue({ bus, logger, scope: () => options.scope ?? 'private' });
  const privateStore = makeStore();
  const memory = createPrivateMemoryView({
    privateStore,
    publicStore: makeStore(options.publicSeed),
    publicSemanticLimit: 2,
    publicTimeoutMs: 500,
    logger,
  });
  const responded = vi.fn<(payload: EventMap['llm:responded']) => void>();
  bus.on('llm:responded', responded);
  const llmCloud = makeFakeLLM('cloud', { response: { text: 'Saca la pizza.' } });
  const senseLines = vi.fn(() => ['En el equipo del usuario: tiene delante el editor.']);
  const shared = {
    senseLines,
    bus,
    turns,
    capStatus: () => 'under' as const,
    voice: 'cloud' as const,
    llmCloud,
    llmLocal: makeFakeLLM('local'),
    memory,
    memoryReads: { recentLimit: 5, semanticLimit: 3, timeoutMs: 1500 },
    tts: { id: 'tts:noop' } as ITTSModule,
    audioCache: undefined,
    systemPrompt: 'Shiro',
    userId: 'u1',
    simulationSpeed: 0,
    logger,
    now: () => new Date('2026-12-07T17:00:00Z'),
  };
  const ownTurn = createOwnTurn({
    ...shared,
    regulation: () => ({ level: 'low', kinds: new Set(['greeting']) }),
    clientCount: () => 1,
  });
  const reminderTurn = createReminderTurn(shared);
  return { ownTurn, reminderTurn, privateStore, llmCloud, responded, senseLines };
}

describe('turno propio — ámbito', () => {
  it('si nace público, se descarta sin llamar al modelo ni guardar nada', async () => {
    const t = setup({ scope: 'public' });

    const result = await t.ownTurn('greeting');

    expect(result).toMatchObject({ opened: true, outcome: 'cancelled' });
    expect(t.llmCloud.requests).toEqual([]);
    expect(t.responded).not.toHaveBeenCalled();
    expect(t.privateStore.saved).toEqual([]);
    // Lo de los sentidos es privado: a un turno público ni se le pregunta (ADR 0038 §4).
    expect(t.senseLines).not.toHaveBeenCalled();
  });

  it('con memoria pública en su contexto, lo dicho se guarda marcado y el mensaje del bus no lleva la marca', async () => {
    const t = setup({ publicSeed: [saidOnStream] });

    await t.ownTurn('greeting');

    expect(t.privateStore.saved.at(-1)?.metadata).toMatchObject({
      origin: 'shiro',
      unreviewable: true,
    });
    expect(t.responded.mock.calls[0]?.[0]).not.toHaveProperty('unreviewable');
  });

  it('sin memoria pública en su contexto, va sin marca', async () => {
    const t = setup();

    await t.ownTurn('greeting');

    expect(t.senseLines).toHaveBeenCalledOnce();
    const saved = t.privateStore.saved.at(-1);
    expect(saved?.role).toBe('assistant');
    expect(saved?.metadata).not.toHaveProperty('unreviewable');
  });
});

describe('turno de recordatorios — ámbito', () => {
  it('si nace público no dice nada, y quien lo abrió lo ve como cancelado', async () => {
    const t = setup({ scope: 'public' });

    const result = await t.reminderTurn(request);

    expect(result).toMatchObject({ outcome: 'cancelled', stoppedBy: 'cancel', said: [] });
    expect(t.llmCloud.requests).toEqual([]);
    expect(t.responded).not.toHaveBeenCalled();
    expect(t.privateStore.saved).toEqual([]);
    expect(t.senseLines).not.toHaveBeenCalled();
  });

  it('con memoria pública en su contexto, el aviso se guarda marcado', async () => {
    const t = setup({ publicSeed: [saidOnStream] });

    const result = await t.reminderTurn(request);

    expect(result.said).toEqual([pizza]);
    expect(t.privateStore.saved.at(-1)?.metadata).toMatchObject({ unreviewable: true });
    expect(t.responded.mock.calls[0]?.[0]).not.toHaveProperty('unreviewable');
  });
});
