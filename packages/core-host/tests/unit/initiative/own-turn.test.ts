/**
 * Turnos espontáneos de Shiro (ADR 0036 §1 y §7). La cola y el bus son reales.
 * Las promesas diferidas controlan cuándo termina cada etapa del turno.
 */

import {
  EventBus,
  turnTrigger,
  type EventMap,
  type LLMResponse,
  type Note,
} from '@proyecto-shiro/core';
import { describe, expect, it, vi } from 'vitest';
import { AudioCache } from '../../../src/audio/audio-cache.js';
import { createOwnTurn, type OwnTurnOptions } from '../../../src/initiative/own-turn.js';
import { OWN_TURN_PROMPT } from '../../../src/initiative/own-turn-context.js';
import { createTurnQueue } from '../../../src/pipeline/turn-queue.js';
import type { UsageMeter } from '../../../src/usage/usage-meter.js';
import { deferred, makeFakeLLM, makeFakeMemory, makeLogger } from '../../helpers/pipeline-fakes.js';

const note: Note = {
  id: 'a1',
  kind: 'topic',
  text: 'Iba a probar la voz nueva',
  state: 'open',
  yearly: false,
  importance: 'normal',
  sourceIds: [],
  createdAt: '2026-12-01T12:00:00Z',
  updatedAt: '2026-12-01T12:00:00Z',
  raiseCount: 0,
};

const trigger = turnTrigger('greeting');
const audio = { audio: Buffer.from([1]), mimeType: 'audio/mpeg' };

function setup(
  options: Partial<
    Pick<
      OwnTurnOptions,
      'regulation' | 'capStatus' | 'clientCount' | 'voice' | 'usage' | 'onNoteRaised' | 'senseLines'
    >
  > = {},
) {
  const logger = makeLogger();
  const bus = new EventBus<EventMap>({ logger });
  const turns = createTurnQueue({ bus, logger });
  const track = <K extends keyof EventMap>(event: K) => {
    const listener = vi.fn<(payload: EventMap[K]) => void>();
    bus.on(event, listener);
    return listener;
  };
  const accepted = track('turn:accepted');
  const ended = track('turn:ended');
  const responded = track('llm:responded');
  const failed = track('llm:failed');
  const routed = track('router:routed');
  const measured = track('turn:measured');
  const voiced = track('tts:audio');
  const audioEnded = track('tts:audio-ended');
  const llmCloud = makeFakeLLM('cloud', { toolScript: [] });
  const llmLocal = makeFakeLLM('local');
  const memory = makeFakeMemory();
  const save = vi.spyOn(memory, 'save');
  const searchSemantic = vi.fn().mockResolvedValue([]);
  memory.searchSemantic = searchSemantic;
  const synthesize = vi.fn().mockResolvedValue(audio);
  const tts = { id: 'tts:fake', synthesize };
  const child = makeLogger();
  const warn = vi.spyOn(child, 'warn');
  const debug = vi.spyOn(child, 'debug');
  vi.spyOn(logger, 'child').mockReturnValue(child);
  const attempt = createOwnTurn({
    bus,
    turns,
    regulation: () => ({ level: 'low', kinds: new Set(['greeting']) }),
    capStatus: () => 'under',
    clientCount: () => 1,
    voice: 'cloud',
    llmCloud,
    llmLocal,
    memory,
    memoryReads: { recentLimit: 5, semanticLimit: 3, timeoutMs: 1500 },
    tts,
    audioCache: new AudioCache(),
    systemPrompt: 'Shiro',
    userId: 'u1',
    simulationSpeed: 0,
    logger,
    now: () => new Date('2026-12-05T15:00:00Z'),
    ...options,
  });
  const open = () => attempt('greeting');
  const enqueue = (origin: 'user' | 'system', gate = Promise.resolve()) =>
    turns.enqueue({
      turnId: origin,
      origin,
      userId: 'u1',
      run: async () => {
        await gate;
        return 'replied';
      },
    });
  return {
    bus,
    turns,
    open,
    attempt,
    enqueue,
    llmCloud,
    llmLocal,
    memory,
    save,
    searchSemantic,
    tts,
    synthesize,
    accepted,
    ended,
    responded,
    failed,
    routed,
    measured,
    voiced,
    audioEnded,
    warn,
    debug,
  };
}

function expectNoDelivery(ctx: ReturnType<typeof setup>) {
  expect(ctx.responded).not.toHaveBeenCalled();
  expect(ctx.failed).not.toHaveBeenCalled();
  expect(ctx.save).not.toHaveBeenCalled();
  expect(ctx.synthesize).not.toHaveBeenCalled();
}

describe('turno por un apunte', () => {
  function withNote(onNoteRaised = vi.fn<(raised: Note) => void>()) {
    return setup({
      regulation: () => ({ level: 'normal', kinds: new Set(['greeting', 'topic', 'date']) }),
      onNoteRaised,
    });
  }

  it.each([{ ...note, kind: 'date', dueOn: '2026-12-05' }, note] satisfies Note[])(
    'entrega y guarda un disparo de memoria para $kind',
    async (raised) => {
      const onNoteRaised = vi.fn<(raised: Note) => void>();
      const ctx = withNote(onNoteRaised);
      const trigger = { kind: raised.kind, sense: 'memory' };

      await expect(ctx.attempt({ occasion: 'greeting', note: raised })).resolves.toMatchObject({
        opened: true,
        outcome: 'replied',
      });

      expect(ctx.responded.mock.calls[0]?.[0].trigger).toEqual(trigger);
      expect(ctx.save.mock.calls[0]?.[0].metadata?.trigger).toEqual(trigger);
      const context = ctx.llmCloud.requests[0]?.context;
      expect(context).toContain('- Tu apunte:');
      expect(context).toContain(raised.text);
      expect(context).not.toContain('Apuntes tuyos sobre lo pendiente');
      expect(onNoteRaised.mock.calls).toEqual([[raised]]);
      expect(ctx.responded.mock.invocationCallOrder[0]).toBeLessThan(
        onNoteRaised.mock.invocationCallOrder[0] ?? 0,
      );
      expect(onNoteRaised.mock.invocationCallOrder[0]).toBeLessThan(
        ctx.save.mock.invocationCallOrder[0] ?? 0,
      );
    },
  );

  it('marca una sola vez el apunte aunque se corte la voz', async () => {
    const onNoteRaised = vi.fn<(raised: Note) => void>();
    const ctx = withNote(onNoteRaised);
    const speaking = deferred();
    const synthesis = deferred<typeof audio>();
    ctx.synthesize.mockImplementation(() => {
      speaking.resolve();
      return synthesis.promise;
    });
    const result = ctx.attempt({ occasion: 'greeting', note });
    await speaking.promise;
    const next = ctx.enqueue('user');

    await expect(result).resolves.toMatchObject({ opened: true, outcome: 'replied' });
    await next;
    synthesis.resolve(audio);
    expect(ctx.voiced).not.toHaveBeenCalled();
    expect(onNoteRaised.mock.calls).toEqual([[note]]);
  });

  it.each(['silent', 'failed', 'cancelled'] as const)(
    'no marca el apunte si acaba en %s antes de entregar',
    async (outcome) => {
      const onNoteRaised = vi.fn<(raised: Note) => void>();
      const ctx = withNote(onNoteRaised);
      const generate = vi.spyOn(ctx.llmCloud, 'generate');
      const thinking = deferred();
      const answer = deferred<LLMResponse>();
      if (outcome === 'silent') generate.mockResolvedValue({ text: '', silent: true });
      else if (outcome === 'failed') generate.mockRejectedValue(new Error('modelo caído'));
      else
        generate.mockImplementation(() => {
          thinking.resolve();
          return answer.promise;
        });

      const result = ctx.attempt({ occasion: 'greeting', note });
      if (outcome === 'cancelled') {
        await thinking.promise;
        const turnId = ctx.accepted.mock.calls[0]?.[0].turnId ?? '';
        await ctx.bus.emit('turn:cancel', { turnId, userId: 'u1' });
        answer.resolve({ text: 'Demasiado tarde' });
      }

      await expect(result).resolves.toMatchObject({ opened: true, outcome });
      expectNoDelivery(ctx);
      expect(onNoteRaised).not.toHaveBeenCalled();
    },
  );

  it('conserva la respuesta, la memoria y la voz si falla el marcado', async () => {
    const err = new Error('almacén caído');
    const onNoteRaised = vi.fn<(raised: Note) => void>(() => {
      throw err;
    });
    const ctx = withNote(onNoteRaised);

    await expect(ctx.attempt({ occasion: 'greeting', note })).resolves.toMatchObject({
      opened: true,
      outcome: 'replied',
    });
    expect(onNoteRaised.mock.calls).toEqual([[note]]);
    expect(ctx.warn.mock.calls).toEqual([
      [
        'no se pudo anotar que el apunte se sacó',
        { err, kind: 'topic', turnId: ctx.responded.mock.calls[0]?.[0].turnId },
      ],
    ]);
    expect(ctx.responded).toHaveBeenCalledTimes(1);
    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.voiced).toHaveBeenCalledTimes(1);
  });

  it.each(['greeting', 'topic'] as const)(
    'bloquea el apunte si el regulador solo admite %s',
    async (allowed) => {
      const ctx = setup({ regulation: () => ({ level: 'normal', kinds: new Set([allowed]) }) });

      await expect(ctx.attempt({ occasion: 'greeting', note })).resolves.toEqual({
        opened: false,
        reason: 'regulator',
      });
      expect(ctx.accepted).not.toHaveBeenCalled();
    },
  );
});

describe('turno por una propuesta (IN-9)', () => {
  it.each([
    ['opinion', 'clock', 'tienes algo tuyo que decir'],
    ['break', 'app', 'Proponle un descanso'],
    ['improve', 'app', 'solo de palabra'],
  ] as const)(
    'abre un turno de %s con su disparo y con lo que se le pide',
    async (kind, sense, asked) => {
      const ctx = setup({ regulation: () => ({ level: 'normal', kinds: new Set([kind]) }) });
      const trigger = { kind, sense };

      await expect(ctx.attempt(kind)).resolves.toMatchObject({ opened: true, outcome: 'replied' });

      expect(ctx.responded.mock.calls[0]?.[0].trigger).toEqual(trigger);
      expect(ctx.save.mock.calls[0]?.[0].metadata?.trigger).toEqual(trigger);
      const context = ctx.llmCloud.requests[0]?.context;
      expect(context).toContain(asked);
      expect(context).not.toContain('undefined');
      expect(context).not.toContain('- Tu apunte:');
    },
  );

  it('no abre una propuesta que el regulador no admite', async () => {
    const ctx = setup();

    await expect(ctx.attempt('break')).resolves.toEqual({ opened: false, reason: 'regulator' });
    expect(ctx.accepted).not.toHaveBeenCalled();
  });
});

describe('entrada del turno propio', () => {
  it.each([
    { reason: 'regulator', enabled: false, cap: 'reached', clients: 0 },
    { reason: 'cap', enabled: true, cap: 'reached', clients: 0 },
    { reason: 'cap-unknown', enabled: true, cap: 'unknown', clients: 0 },
    { reason: 'no-client', enabled: true, cap: 'under', clients: 0 },
  ] as const)('rechaza el intento por $reason', async ({ reason, enabled, cap, clients }) => {
    const capStatus = vi.fn(() => cap);
    const clientCount = vi.fn(() => clients);
    const ctx = setup({
      regulation: () => ({ level: 'low', kinds: new Set(enabled ? ['greeting'] : ['return']) }),
      capStatus,
      clientCount,
    });
    const idle = vi.spyOn(ctx.turns, 'idle');

    await expect(ctx.open()).resolves.toEqual({ opened: false, reason });
    expect(capStatus).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(clientCount).toHaveBeenCalledTimes(cap === 'under' ? 1 : 0);
    expect(idle).not.toHaveBeenCalled();
    expect(ctx.accepted).not.toHaveBeenCalled();
    expect(ctx.llmCloud.requests).toEqual([]);
    expect(ctx.llmLocal.requests).toEqual([]);
    expect(ctx.debug).toHaveBeenCalledTimes(1);
  });

  it('rechaza el intento si la cola está ocupada', async () => {
    const ctx = setup();
    const gate = deferred();
    const owner = ctx.enqueue('user', gate.promise);
    try {
      await expect(ctx.open()).resolves.toEqual({ opened: false, reason: 'busy' });
      expect(ctx.accepted).toHaveBeenCalledTimes(1);
      expect(ctx.llmCloud.requests).toEqual([]);
      expect(ctx.llmLocal.requests).toEqual([]);
      expect(ctx.debug).toHaveBeenCalledTimes(1);
    } finally {
      gate.resolve();
      await owner;
    }
  });
});

describe('turno propio', () => {
  it('lleva lo que saben los sentidos con los datos del momento', async () => {
    const senseLines = vi.fn(() => ['En el equipo del usuario: tiene delante Zoom (una llamada).']);
    const ctx = setup({ senseLines });

    await ctx.open();

    const blocks = ctx.llmCloud.requests[0]?.context?.split('\n\n') ?? [];
    const moment = blocks.find((block) => block.startsWith('Datos del momento'));
    expect(
      moment?.endsWith('\n- En el equipo del usuario: tiene delante Zoom (una llamada).'),
    ).toBe(true);
    expect(senseLines).toHaveBeenCalledOnce();
  });

  it.each(['local', 'cloud'] as const)(
    'entrega y guarda la respuesta escrita por %s',
    async (voice) => {
      const ctx = setup({ voice });
      const [used, unused] =
        voice === 'local' ? [ctx.llmLocal, ctx.llmCloud] : [ctx.llmCloud, ctx.llmLocal];
      const result = await ctx.open();
      const turnId = ctx.accepted.mock.calls[0]?.[0].turnId;
      const reply = { text: `${voice} responde`, emotion: 'neutral', userId: 'u1' };
      const tag = { turnId, origin: 'shiro' };

      expect(ctx.accepted.mock.calls).toEqual([
        [{ ...tag, userId: 'u1', trigger, scope: 'private' }],
      ]);
      expect(used.requests).toMatchObject([
        { text: OWN_TURN_PROMPT, allowSilent: true, systemPrompt: 'Shiro' },
      ]);
      expect(used.requests[0]?.context).toMatch(/^Datos del momento[^]*\n\nTurno propio/);
      expect(used.requests[0]).not.toHaveProperty('onUsage');
      expect(unused.requests).toEqual([]);
      expect(ctx.llmCloud.toolRequests).toEqual([]);
      expect(ctx.responded.mock.calls).toMatchObject([
        [{ ...reply, ...tag, trigger, tier: voice }],
      ]);
      expect(ctx.memory.saved).toMatchObject([
        {
          text: reply.text,
          userId: 'u1',
          role: 'assistant',
          metadata: { origin: 'shiro', trigger, tier: voice },
        },
      ]);
      expect(ctx.voiced).toHaveBeenCalledWith(expect.objectContaining({ turnId }));
      expect(ctx.ended.mock.calls).toEqual([[{ ...tag, userId: 'u1', outcome: 'replied' }]]);
      expect(result).toEqual({ opened: true, turnId, outcome: 'replied' });
      expect(ctx.routed).not.toHaveBeenCalled();
      expect(ctx.measured).not.toHaveBeenCalled();
    },
  );

  it('añade el momento y los comentarios propios después de la memoria reciente', async () => {
    const ctx = setup();
    const timestamp = '2026-12-05T14:00:00Z';
    ctx.memory.saved.push(
      { id: 'user', role: 'user', text: 'Hola', userId: 'u1', timestamp },
      { id: 'reply', role: 'assistant', text: 'Qué tal', userId: 'u1', timestamp },
      {
        id: 'own',
        role: 'assistant',
        text: 'Mira las nubes',
        userId: 'u1',
        timestamp,
        metadata: { origin: 'shiro', trigger },
      },
    );

    await ctx.open();

    const [recent, moment, own] = ctx.llmCloud.requests[0]?.context?.split('\n\n') ?? [];
    expect(recent).toContain('Shiro (por su cuenta): Mira las nubes');
    expect(moment).toContain('Último mensaje del usuario: hace 1 hora.');
    expect(own).toContain('Lo último que dijiste por tu cuenta: «Mira las nubes».');
    expect(own).not.toContain('Qué tal');
    expect(ctx.searchSemantic).not.toHaveBeenCalled();
  });

  it.each([
    { outcome: 'replied', response: { text: 'Buenos días' }, warnings: 0 },
    { outcome: 'silent', response: { text: '', silent: true }, warnings: 0 },
    { outcome: 'failed', response: { text: ' \n ' }, warnings: 1 },
    { outcome: 'failed', response: undefined, warnings: 1 },
  ] satisfies { outcome: string; response: LLMResponse | undefined; warnings: number }[])(
    'cierra el medidor al acabar como $outcome (respuesta: $response)',
    async ({ outcome, response, warnings }) => {
      const onLLM = vi.fn();
      const finish = vi.fn().mockResolvedValue(undefined);
      const meterTTS = vi.fn((tts: OwnTurnOptions['tts']) => tts);
      const usage: UsageMeter = {
        forTurn: vi.fn(() => ({ onLLM, meterTTS, finish })),
        report: () => Promise.resolve(),
        capStatus: () => 'under',
      };
      const ctx = setup({ usage });
      const generate = vi.spyOn(ctx.llmCloud, 'generate');
      if (response === undefined) generate.mockRejectedValue(new Error('modelo caído'));
      else generate.mockResolvedValue(response);

      await expect(ctx.open()).resolves.toMatchObject({ opened: true, outcome });

      expect(generate).toHaveBeenCalledTimes(1);
      expect(generate).toHaveBeenCalledWith(expect.objectContaining({ onUsage: onLLM }));
      expect(usage.forTurn).toHaveBeenCalledWith('shiro');
      expect(finish).toHaveBeenCalledTimes(1);
      expect(ctx.warn).toHaveBeenCalledTimes(warnings);
      expect(ctx.llmLocal.requests).toEqual([]);
      if (outcome === 'replied') expect(meterTTS).toHaveBeenCalledWith(ctx.tts);
      else expectNoDelivery(ctx);
    },
  );

  it.each(['user', 'system', 'cancel'] as const)(
    'descarta mientras piensa si llega %s',
    async (incoming) => {
      const ctx = setup();
      const thinking = deferred<AbortSignal | undefined>();
      const answer = deferred();
      vi.spyOn(ctx.llmCloud, 'generate').mockImplementation(async ({ signal }) => {
        thinking.resolve(signal);
        await answer.promise;
        if (incoming === 'cancel') signal?.throwIfAborted();
        return { text: 'Demasiado tarde' };
      });
      const opened = ctx.open();
      const signal = await thinking.promise;
      const turnId = ctx.accepted.mock.calls[0]?.[0].turnId ?? '';
      const next = incoming === 'cancel' ? undefined : ctx.enqueue(incoming);
      if (incoming === 'cancel') await ctx.bus.emit('turn:cancel', { turnId, userId: 'u1' });
      expect(signal?.aborted).toBe(true);
      answer.resolve();

      await expect(opened).resolves.toEqual({ opened: true, turnId, outcome: 'cancelled' });
      await next;
      expectNoDelivery(ctx);
      expect(ctx.warn).not.toHaveBeenCalled();
    },
  );

  it('descarta sin llamar al modelo si llega un mensaje mientras lee la memoria', async () => {
    const ctx = setup();
    const reading = deferred();
    const read = deferred<never[]>();
    vi.spyOn(ctx.memory, 'getRecent').mockImplementation(() => {
      reading.resolve();
      return read.promise;
    });
    const opened = ctx.open();
    await reading.promise;
    const next = ctx.enqueue('user');
    read.resolve([]);

    await expect(opened).resolves.toMatchObject({ opened: true, outcome: 'cancelled' });
    await next;
    expect(ctx.llmCloud.requests).toEqual([]);
    expectNoDelivery(ctx);
  });

  it.each(['system', 'user'] as const)(
    'con el texto entregado, la voz respeta la llegada de %s',
    async (origin) => {
      const ctx = setup();
      const speaking = deferred();
      const synthesis = deferred<typeof audio>();
      ctx.synthesize.mockImplementation(() => {
        speaking.resolve();
        return synthesis.promise;
      });
      const opened = ctx.open();
      await speaking.promise;
      expect(ctx.responded).toHaveBeenCalledTimes(1);
      const next = ctx.enqueue(origin);
      if (origin === 'system') synthesis.resolve(audio);

      await expect(opened).resolves.toMatchObject({ opened: true, outcome: 'replied' });
      await next;
      if (origin === 'user') synthesis.resolve(audio);
      expect(ctx.voiced).toHaveBeenCalledTimes(origin === 'system' ? 1 : 0);
      expect(ctx.audioEnded.mock.calls).toEqual(
        origin === 'user'
          ? [[{ userId: 'u1', turnId: ctx.responded.mock.calls[0]?.[0].turnId }]]
          : [],
      );
      expect(ctx.memory.saved).toHaveLength(1);
    },
  );

  it('si falla el guardado, conserva la respuesta y la voz', async () => {
    const ctx = setup();
    ctx.save.mockRejectedValue(new Error('memoria caída'));

    await expect(ctx.open()).resolves.toMatchObject({ opened: true, outcome: 'replied' });
    expect(ctx.responded).toHaveBeenCalledTimes(1);
    expect(ctx.voiced).toHaveBeenCalledTimes(1);
    expect(ctx.warn).toHaveBeenCalledTimes(1);
  });
});
