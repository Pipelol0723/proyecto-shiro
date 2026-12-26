/**
 * Repetir en voz algo que Shiro ya dijo (ADR 0020, nota del 2026-12-25).
 *
 * El texto llega de un cliente: solo se dice si está en la memoria del ámbito
 * en que se pide, dicho por Shiro.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '@proyecto-shiro/core';
import type { EventMap, ITTSModule, MemoryEntry, MemoryScope } from '@proyecto-shiro/core';
import { AudioCache } from '../../../src/audio/audio-cache.js';
import { createTurnQueue } from '../../../src/pipeline/turn-queue.js';
import { wireVoiceRepeat } from '../../../src/pipeline/voice-repeat.js';
import { deferred, makeFakeMemory, makeLogger } from '../../helpers/pipeline-fakes.js';

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

const said = (over: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id: 'a1',
  role: 'assistant',
  text: 'Tres cosas.',
  timestamp: '2026-12-25T20:00:00.000Z',
  userId: 'u1',
  metadata: { emotion: 'divertida' },
  ...over,
});

function setup({ scope = 'private', hold }: { scope?: MemoryScope; hold?: Promise<void> } = {}) {
  const bus = new EventBus<EventMap>({ logger: makeLogger() });
  const stores = { private: makeFakeMemory(), public: makeFakeMemory() };
  const synthesize = vi.fn<ITTSModule['synthesize']>(async () => {
    await hold;
    return { audio: Buffer.from([1]), mimeType: 'audio/mpeg' };
  });
  const audios: EventMap['tts:audio'][] = [];
  const audioEnded: EventMap['tts:audio-ended'][] = [];
  const responded: EventMap['llm:responded'][] = [];
  const ended: EventMap['turn:ended'][] = [];
  bus.on('tts:audio', (p) => {
    audios.push(p);
  });
  bus.on('tts:audio-ended', (p) => {
    audioEnded.push(p);
  });
  bus.on('llm:responded', (p) => {
    responded.push(p);
  });
  bus.on('turn:ended', (p) => {
    ended.push(p);
  });
  const audioCache = new AudioCache();
  const turns = createTurnQueue({ bus, logger: makeLogger(), scope: () => scope });
  const finish = vi.fn(() => Promise.resolve());
  const forTurn = vi.fn(() => ({
    onLLM: () => undefined,
    meterTTS: (tts: ITTSModule) => tts,
    finish,
  }));
  disposers.push(
    wireVoiceRepeat({
      bus,
      turns,
      memoryFor: (wanted) => stores[wanted],
      tts: { id: 'tts:spy', synthesize },
      audioCache,
      simulationSpeed: 0,
      logger: makeLogger(),
      usage: { forTurn, report: () => Promise.resolve(), capStatus: () => 'under' },
    }),
    () => {
      turns.dispose();
    },
  );
  const repeat = async (over: Record<string, unknown> = {}): Promise<void> => {
    await bus.emit('tts:repeat', { turnId: 'r1', text: 'Tres cosas.', userId: 'u1', ...over });
  };
  const settled = (count = 1): Promise<void> =>
    vi.waitFor(() => {
      expect(ended).toHaveLength(count);
    });
  return {
    bus,
    stores,
    synthesize,
    audios,
    audioEnded,
    responded,
    ended,
    turns,
    forTurn,
    finish,
    repeat,
    settled,
  };
}

describe('wireVoiceRepeat', () => {
  it('dice otra vez, con su emoción, algo que Shiro ya dijo, y no lo cuenta como respuesta', async () => {
    const ctx = setup();
    ctx.stores.private.saved.push(said());

    await ctx.repeat();
    await ctx.settled();

    expect(ctx.synthesize).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Tres cosas.', emotion: 'divertida' }),
    );
    // La voz lleva el id que puso el cliente: así sabe que es la que pidió.
    expect(ctx.audios).toMatchObject([{ turnId: 'r1', userId: 'u1' }]);
    expect(ctx.responded).toEqual([]);
    expect(ctx.stores.private.saved).toHaveLength(1);
    expect(ctx.ended).toMatchObject([{ turnId: 'r1', origin: 'system', outcome: 'replied' }]);
  });

  it('el gasto de la voz se anota al dueño, que es quien lo pide', async () => {
    const ctx = setup();
    ctx.stores.private.saved.push(said());

    await ctx.repeat();
    await ctx.settled();

    expect(ctx.forTurn).toHaveBeenCalledWith('user');
    expect(ctx.finish).toHaveBeenCalledOnce();
  });

  it.each([
    ['un texto que nadie dijo', said({ text: 'Otra cosa.' })],
    ['un texto que dijo el dueño', said({ role: 'user' })],
    ['una acción', said({ role: 'tool' })],
  ])('%s no se dice, y el cliente deja de esperar la voz', async (_what, entry) => {
    const ctx = setup();
    ctx.stores.private.saved.push(entry);

    await ctx.repeat();
    await ctx.settled();

    expect(ctx.synthesize).not.toHaveBeenCalled();
    expect(ctx.audios).toEqual([]);
    expect(ctx.audioEnded).toEqual([{ userId: 'u1', turnId: 'r1' }]);
    expect(ctx.ended).toMatchObject([{ outcome: 'silent' }]);
  });

  it('con un modo público puesto no repite algo privado', async () => {
    const ctx = setup({ scope: 'public' });
    ctx.stores.private.saved.push(said());

    await ctx.repeat();
    await ctx.settled();
    expect(ctx.synthesize).not.toHaveBeenCalled();

    ctx.stores.public.saved.push(said());
    await ctx.repeat({ turnId: 'r2' });
    await ctx.settled(2);
    expect(ctx.audios).toMatchObject([{ turnId: 'r2' }]);
  });

  it('una emoción guardada que no conoce se dice neutral', async () => {
    const ctx = setup();
    ctx.stores.private.saved.push(said({ metadata: { emotion: 'inventada' } }));

    await ctx.repeat();
    await ctx.settled();

    expect(ctx.synthesize).toHaveBeenCalledWith(expect.objectContaining({ emotion: 'neutral' }));
  });

  it('si el dueño escribe mientras prepara la voz, ya no sale', async () => {
    const gate = deferred();
    const ctx = setup({ hold: gate.promise });
    ctx.stores.private.saved.push(said());

    await ctx.repeat();
    await vi.waitFor(() => {
      expect(ctx.synthesize).toHaveBeenCalled();
    });
    const owner = ctx.turns.enqueue({
      turnId: 't1',
      origin: 'user',
      userId: 'u1',
      run: () => Promise.resolve('replied'),
    });
    gate.resolve();
    await owner;

    expect(ctx.audios).toEqual([]);
    expect(ctx.audioEnded).toEqual([{ userId: 'u1', turnId: 'r1' }]);
    // No llegó a decirse nada: no es una respuesta.
    expect(ctx.ended).toMatchObject([
      { turnId: 'r1', outcome: 'silent' },
      { turnId: 't1', outcome: 'replied' },
    ]);
  });

  it('si ninguna voz funciona, el turno falla y el cliente deja de esperarla', async () => {
    const ctx = setup();
    ctx.stores.private.saved.push(said());
    ctx.synthesize.mockRejectedValue(new Error('sin red'));

    await ctx.repeat();
    await ctx.settled();

    expect(ctx.audioEnded).toEqual([{ userId: 'u1', turnId: 'r1' }]);
    expect(ctx.ended).toMatchObject([{ turnId: 'r1', outcome: 'failed' }]);
  });

  it('si la memoria no se puede leer, no se queda esperando', async () => {
    const ctx = setup();
    ctx.stores.private.getRecent = () => Promise.reject(new Error('disco'));

    await ctx.repeat();
    await ctx.settled();

    expect(ctx.audioEnded).toEqual([{ userId: 'u1', turnId: 'r1' }]);
  });

  it.each([
    ['sin id', { turnId: undefined }],
    ['con un id vacío', { turnId: '' }],
    ['con un id enorme', { turnId: 'x'.repeat(200) }],
    ['sin texto', { text: undefined }],
    ['con un texto que no lo es', { text: { a: 1 } }],
    ['sin usuario', { userId: 7 }],
  ])('una petición %s se ignora', async (_what, over) => {
    const ctx = setup();
    ctx.stores.private.saved.push(said());

    await ctx.repeat(over);
    await new Promise((resolve) => setImmediate(resolve));

    expect(ctx.turns.idle()).toBe(true);
    expect(ctx.ended).toEqual([]);
  });

  it('al desmontarlo deja de escuchar', async () => {
    const ctx = setup();
    ctx.stores.private.saved.push(said());
    disposers[0]?.();

    await ctx.repeat();
    await new Promise((resolve) => setImmediate(resolve));

    expect(ctx.ended).toEqual([]);
  });
});
