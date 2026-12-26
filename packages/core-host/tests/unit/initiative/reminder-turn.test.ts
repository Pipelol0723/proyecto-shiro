import { EventBus, turnTrigger, type EventMap, type ITTSModule } from '@proyecto-shiro/core';
import type { Reminder } from '@proyecto-shiro/core/node';
import { describe, expect, it, vi } from 'vitest';
import { AudioCache } from '../../../src/audio/audio-cache.js';
import {
  createReminderTurn,
  type ReminderTurnOptions,
  type ReminderTurnRequest,
} from '../../../src/initiative/reminder-turn.js';
import { REMINDER_TURN_PROMPT } from '../../../src/initiative/reminder-turn-context.js';
import { createTurnQueue } from '../../../src/pipeline/turn-queue.js';
import type { UsageMeter } from '../../../src/usage/usage-meter.js';
import { deferred, makeFakeLLM, makeFakeMemory, makeLogger } from '../../helpers/pipeline-fakes.js';

const now = new Date('2026-12-07T17:00:00Z');
const pizza: Reminder = {
  id: 'pizza',
  text: 'sacar la pizza',
  dueAt: now.getTime(),
  createdAt: 0,
  importance: 'normal',
  state: 'scheduled',
};
const plants = { ...pizza, id: 'plants', text: 'regar las plantas' };
const trigger = turnTrigger('reminder');
const audio = { audio: Buffer.from([1]), mimeType: 'audio/mpeg' };
/** Lo que redacta el modelo de mentira: menciona los dos avisos de estos tests. */
const modelText = 'Saca la pizza y riega las plantas.';

function setup(
  options: Partial<
    Pick<ReminderTurnOptions, 'capStatus' | 'freeTts' | 'voice' | 'usage' | 'senseLines'>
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
  const responded = track('llm:responded');
  const voiced = track('tts:audio');
  const audioEnded = track('tts:audio-ended');
  const llmCloud = makeFakeLLM('cloud', { toolScript: [], response: { text: modelText } });
  const llmLocal = makeFakeLLM('local', { response: { text: modelText } });
  const memory = makeFakeMemory();
  const synthesize = vi.fn<ITTSModule['synthesize']>().mockResolvedValue(audio);
  const tts = { id: 'pagada', synthesize };
  const child = makeLogger();
  const warn = vi.spyOn(child, 'warn');
  vi.spyOn(logger, 'child').mockReturnValue(child);
  const turn = createReminderTurn({
    bus,
    turns,
    capStatus: () => 'under',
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
    now: () => now,
    ...options,
  });
  const open = (request: Partial<ReminderTurnRequest> = {}) =>
    turn({ reminders: [pizza], muted: false, stillWanted: () => true, ...request });
  const enqueue = (origin: 'user' | 'system', gate = Promise.resolve()) =>
    turns.enqueue({
      turnId: origin,
      userId: 'u1',
      origin,
      run: async () => {
        await gate;
        return 'replied';
      },
    });
  return {
    turns,
    open,
    enqueue,
    accepted,
    responded,
    voiced,
    audioEnded,
    llmCloud,
    llmLocal,
    memory,
    synthesize,
    warn,
    tts,
    turnId: () =>
      accepted.mock.calls.find(([event]) => event.trigger?.kind === 'reminder')?.[0].turnId ?? '',
  };
}

function holdModel(ctx: ReturnType<typeof setup>) {
  const thinking = deferred<AbortSignal | undefined>();
  const answer = deferred();
  vi.spyOn(ctx.llmCloud, 'generate').mockImplementation(async ({ signal }) => {
    thinking.resolve(signal);
    await answer.promise;
    return { text: modelText };
  });
  return { thinking, answer };
}

describe('turno de recordatorios', () => {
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

  it.each(['cloud', 'local'] as const)('entrega y guarda lo que redacta %s', async (voice) => {
    const onLLM = vi.fn();
    const finish = vi.fn().mockResolvedValue(undefined);
    const meterTTS = vi.fn((tts: ITTSModule) => tts);
    const forTurn = vi.fn(() => ({ onLLM, meterTTS, finish }));
    const ctx = setup({
      voice,
      usage: { forTurn, report: () => Promise.resolve(), capStatus: () => 'under' },
    });
    ctx.memory.saved.push({
      id: 'anterior',
      role: 'user',
      text: 'Buenos días',
      userId: 'u1',
      timestamp: now.toISOString(),
    });
    const opened = ctx.open();
    expect(ctx.turns.idle()).toBe(false);
    const { turnId } = await opened;
    expect(ctx.accepted.mock.calls).toEqual([
      [{ origin: 'shiro', turnId, userId: 'u1', trigger, scope: 'private' }],
    ]);
    const [used, unused] =
      voice === 'cloud' ? [ctx.llmCloud, ctx.llmLocal] : [ctx.llmLocal, ctx.llmCloud];
    const request = used.requests[0];
    expect(request).toMatchObject({
      text: REMINDER_TURN_PROMPT,
      systemPrompt: 'Shiro',
      onUsage: onLLM,
    });
    expect(request).not.toHaveProperty('allowSilent');
    expect(request?.signal?.aborted).toBe(false);
    expect(request?.context).toMatch(
      /Buenos días[^]*Datos del momento[^]*Turno propio[^]*«sacar la pizza»/u,
    );
    expect(unused.requests).toHaveLength(0);
    expect(used.toolRequests).toHaveLength(0);
    const metadata = {
      origin: 'shiro',
      trigger,
      emotion: 'neutral',
      tier: voice,
      latencyMs: ctx.responded.mock.calls[0]?.[0].latencyMs,
    };
    expect(typeof metadata.latencyMs).toBe('number');
    expect(ctx.responded.mock.calls).toEqual([
      [{ ...metadata, text: modelText, turnId, userId: 'u1' }],
    ]);
    expect(ctx.memory.saved.at(-1)).toMatchObject({
      role: 'assistant',
      userId: 'u1',
      text: modelText,
      metadata,
    });
    expect(ctx.voiced).toHaveBeenCalledTimes(1);
    expect(forTurn).toHaveBeenCalledWith('shiro');
    expect(meterTTS).toHaveBeenCalledWith(ctx.tts);
    expect(finish).toHaveBeenCalledTimes(1);
    await expect(opened).resolves.toEqual({ turnId, outcome: 'replied', said: [pizza] });
  });

  it.each(['error', 'vacío'] as const)(
    'usa el texto fijo si el modelo devuelve %s',
    async (failure) => {
      const ctx = setup();
      const generate = vi.spyOn(ctx.llmCloud, 'generate');
      if (failure === 'error') generate.mockRejectedValue(new Error('modelo caído'));
      else generate.mockResolvedValue({ text: '  \n', silent: true });
      await expect(ctx.open()).resolves.toMatchObject({ outcome: 'replied', said: [pizza] });
      const reply = ctx.responded.mock.calls[0]?.[0];
      expect(reply).toMatchObject({
        text: 'Recordatorio: sacar la pizza.',
        fallback: true,
        emotion: 'neutral',
      });
      expect(reply).not.toHaveProperty('tier');
      expect(ctx.memory.saved[0]?.metadata).toMatchObject({ fallback: true });
      expect(ctx.warn).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['uno', 'ninguno'] as const)(
    'añade con el texto fijo los avisos que el modelo no menciona (%s)',
    async (mentioned) => {
      const ctx = setup();
      const written = mentioned === 'uno' ? 'Oye, saca la pizza.' : '  ¡Hola! ¿Qué tal?  ';
      vi.spyOn(ctx.llmCloud, 'generate').mockResolvedValue({ text: written, emotion: 'feliz' });
      await expect(ctx.open({ reminders: [pizza, plants] })).resolves.toMatchObject({
        outcome: 'replied',
        said: [pizza, plants],
      });
      const reply = ctx.responded.mock.calls[0]?.[0];
      expect(reply).toMatchObject({
        text:
          mentioned === 'uno'
            ? 'Oye, saca la pizza. Recordatorio: regar las plantas.'
            : '¡Hola! ¿Qué tal? Recordatorios: sacar la pizza; regar las plantas.',
        emotion: 'feliz',
        tier: 'cloud',
      });
      expect(reply).not.toHaveProperty('fallback');
      expect(ctx.memory.saved.at(-1)?.text).toBe(reply?.text);
      expect(ctx.warn).toHaveBeenCalledTimes(1);
    },
  );

  it('avisa a quien lo abrió en cuanto entrega el texto, antes de la voz', async () => {
    const ctx = setup();
    const seen: number[][] = [];
    const onDelivered = vi.fn(() => {
      seen.push([ctx.responded.mock.calls.length, ctx.voiced.mock.calls.length]);
    });
    await ctx.open({ onDelivered });
    expect(seen).toEqual([[1, 0]]);
    expect(ctx.voiced).toHaveBeenCalledTimes(1);
  });

  it('con la entrega cuenta qué texto salió y de qué avisos', async () => {
    const ctx = setup();
    const onDelivered = vi.fn<NonNullable<ReminderTurnRequest['onDelivered']>>();
    // El dueño canceló el de la pizza: el texto solo lleva el de las plantas.
    const result = await ctx.open({
      reminders: [pizza, plants],
      stillWanted: (id) => id !== pizza.id,
      onDelivered,
    });
    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(onDelivered).toHaveBeenCalledWith({
      turnId: result.turnId,
      text: ctx.responded.mock.calls[0]?.[0].text,
      said: [plants],
    });
  });

  it('no avisa de la entrega si el turno se para antes del texto', async () => {
    const ctx = setup();
    const { thinking, answer } = holdModel(ctx);
    const onDelivered = vi.fn();
    const opened = ctx.open({ onDelivered });
    await thinking.promise;
    const next = ctx.enqueue('user');
    answer.resolve();
    await expect(opened).resolves.toMatchObject({ outcome: 'cancelled', stoppedBy: 'owner' });
    await next;
    expect(onDelivered).not.toHaveBeenCalled();
  });

  it.each(['reached', 'unknown'] as const)(
    'con tope %s habla con la voz gratis y sin modelo',
    async (cap) => {
      const synthesize = vi.fn<ITTSModule['synthesize']>().mockResolvedValue(audio);
      const forTurn = vi.fn<NonNullable<ReminderTurnOptions['usage']>['forTurn']>();
      const ctx = setup({
        capStatus: () => cap,
        freeTts: { id: 'gratis', synthesize },
        usage: { forTurn, report: () => Promise.resolve(), capStatus: () => cap },
      });
      await expect(ctx.open()).resolves.toMatchObject({ outcome: 'replied', said: [pizza] });
      expect(ctx.llmCloud.requests).toHaveLength(0);
      expect(ctx.llmLocal.requests).toHaveLength(0);
      expect(forTurn).not.toHaveBeenCalled();
      expect(synthesize).toHaveBeenCalledTimes(1);
      expect(ctx.synthesize).not.toHaveBeenCalled();
      const reply = ctx.responded.mock.calls[0]?.[0];
      expect(reply).toMatchObject({ text: 'Recordatorio: sacar la pizza.', emotion: 'neutral' });
      expect(reply).not.toHaveProperty('tier');
      expect(reply).not.toHaveProperty('fallback');
    },
  );

  it.each(['sin voz gratis', 'silenciado'] as const)(
    'entrega solo texto si está %s',
    async (mode) => {
      const ctx = setup({ capStatus: () => (mode === 'silenciado' ? 'under' : 'reached') });
      await expect(ctx.open({ muted: mode === 'silenciado' })).resolves.toMatchObject({
        outcome: 'replied',
        said: [pizza],
      });
      expect(ctx.responded).toHaveBeenCalledTimes(1);
      expect(ctx.synthesize).not.toHaveBeenCalled();
      expect(ctx.voiced).not.toHaveBeenCalled();
      expect(ctx.audioEnded.mock.calls).toEqual([[{ userId: 'u1', turnId: ctx.turnId() }]]);
    },
  );

  it.each(['espera', 'se cancela'] as const)('con la cola ocupada se encola y %s', async (mode) => {
    const gate = deferred();
    const ctx = setup();
    const queued = ctx.enqueue('user', gate.promise);
    const opened = ctx.open();
    expect(ctx.accepted).toHaveBeenCalledTimes(2);
    expect(ctx.llmCloud.requests).toHaveLength(0);
    if (mode === 'se cancela') expect(ctx.turns.cancel(ctx.turnId())).toBe(true);
    gate.resolve();
    await queued;
    await expect(opened).resolves.toMatchObject(
      mode === 'se cancela'
        ? { outcome: 'cancelled', stoppedBy: 'cancel', said: [] }
        : { outcome: 'replied', said: [pizza] },
    );
    expect(ctx.responded).toHaveBeenCalledTimes(mode === 'se cancela' ? 0 : 1);
  });

  it.each(['user', 'system'] as const)(
    'durante la redacción respeta la llegada de %s',
    async (origin) => {
      const ctx = setup();
      const { thinking, answer } = holdModel(ctx);
      const opened = ctx.open();
      const signal = await thinking.promise;
      const next = ctx.enqueue(origin);
      expect(signal?.aborted).toBe(origin === 'user');
      answer.resolve();
      await expect(opened).resolves.toMatchObject(
        origin === 'user'
          ? { outcome: 'cancelled', stoppedBy: 'owner', said: [] }
          : { outcome: 'replied', said: [pizza] },
      );
      await next;
      expect(ctx.responded).toHaveBeenCalledTimes(origin === 'user' ? 0 : 1);
    },
  );

  it('conserva lo dicho si el dueño para la voz', async () => {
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
    expect(ctx.turns.cancel(ctx.turnId())).toBe(true);
    await expect(opened).resolves.toMatchObject({
      outcome: 'cancelled',
      stoppedBy: 'cancel',
      said: [pizza],
    });
    synthesis.resolve(audio);
    expect(ctx.voiced).not.toHaveBeenCalled();
    expect(ctx.audioEnded).toHaveBeenCalledTimes(1);
  });

  it('omite del contexto el aviso cancelado antes del turno', async () => {
    const ctx = setup();
    await expect(
      ctx.open({
        reminders: [pizza, plants],
        stillWanted: (id) => id !== pizza.id,
      }),
    ).resolves.toMatchObject({ outcome: 'replied', said: [plants] });
    expect(ctx.llmCloud.requests[0]?.context).toContain(plants.text);
    expect(ctx.llmCloud.requests[0]?.context).not.toContain(pizza.text);
  });

  it.each(['uno', 'todos'] as const)(
    'descarta el texto redactado si se cancelan %s durante la llamada',
    async (cancelled) => {
      const ctx = setup();
      const { thinking, answer } = holdModel(ctx);
      const wanted = new Set([pizza.id, plants.id]);
      const opened = ctx.open({ reminders: [pizza, plants], stillWanted: (id) => wanted.has(id) });
      await thinking.promise;
      wanted.delete(pizza.id);
      if (cancelled === 'todos') wanted.clear();
      answer.resolve();
      if (cancelled === 'todos') {
        await expect(opened).resolves.toMatchObject({
          outcome: 'cancelled',
          stoppedBy: 'empty',
          said: [],
        });
        expect(ctx.responded).not.toHaveBeenCalled();
      } else {
        await expect(opened).resolves.toMatchObject({ outcome: 'replied', said: [plants] });
        const reply = ctx.responded.mock.calls[0]?.[0];
        expect(reply?.text).toBe('Recordatorio: regar las plantas.');
        expect(reply).not.toHaveProperty('fallback');
        expect(reply).not.toHaveProperty('tier');
      }
    },
  );

  it('acaba como vacío si ya se habían cancelado todos', async () => {
    const ctx = setup();
    await expect(ctx.open({ stillWanted: () => false })).resolves.toMatchObject({
      outcome: 'cancelled',
      stoppedBy: 'empty',
      said: [],
    });
    expect(ctx.llmCloud.requests).toHaveLength(0);
    expect(ctx.responded).not.toHaveBeenCalled();
  });

  it('conserva la voz si falla el guardado', async () => {
    const ctx = setup();
    vi.spyOn(ctx.memory, 'save').mockRejectedValue(new Error('memoria caída'));
    await expect(ctx.open()).resolves.toMatchObject({ outcome: 'replied', said: [pizza] });
    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(ctx.voiced).toHaveBeenCalledTimes(1);
  });

  it('si algo falla después de entregar el texto, lo dicho consta', async () => {
    const usage = {
      forTurn: () => ({
        onLLM: () => undefined,
        meterTTS: (tts: ITTSModule) => tts,
        finish: () => Promise.reject(new Error('medidor caído')),
      }),
    } as unknown as UsageMeter;
    const ctx = setup({ usage });
    await expect(ctx.open()).resolves.toMatchObject({ outcome: 'failed', said: [pizza] });
    expect(ctx.responded).toHaveBeenCalledTimes(1);
  });

  it('resuelve como fallido si el turno lanza un error inesperado', async () => {
    const ctx = setup({
      capStatus: () => {
        throw new Error('fallo inesperado');
      },
    });
    await expect(ctx.open()).resolves.toMatchObject({ outcome: 'failed', said: [] });
    expect(ctx.responded).not.toHaveBeenCalled();
  });
});
