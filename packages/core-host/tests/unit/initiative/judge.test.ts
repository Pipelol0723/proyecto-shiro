/** El juicio barato de un disparo espontáneo (ADR 0036 §5 y §9). */

import type { LLMCallUsage, LLMResponse } from '@proyecto-shiro/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJudge,
  isYes,
  JUDGE_PROMPT,
  JUDGE_SYSTEM_PROMPT,
  type JudgeOptions,
} from '../../../src/initiative/judge.js';
import type { UsageMeter } from '../../../src/usage/usage-meter.js';
import { deferred, makeFakeLLM, makeFakeMemory, makeLogger } from '../../helpers/pipeline-fakes.js';

const timeoutMs = 100;

function setup(options: Partial<Pick<JudgeOptions, 'mode' | 'usage'>> = {}) {
  const logger = makeLogger();
  const child = makeLogger();
  const warn = vi.spyOn(child, 'warn');
  const debug = vi.spyOn(child, 'debug');
  vi.spyOn(logger, 'child').mockReturnValue(child);
  const llmLocal = makeFakeLLM('local', { response: { text: 'sí' } });
  const llmCloud = makeFakeLLM('cloud', { response: { text: 'no' } });
  const memory = makeFakeMemory();
  const getRecent = vi.spyOn(memory, 'getRecent');
  const searchSemantic = vi.fn().mockResolvedValue([]);
  memory.searchSemantic = searchSemantic;
  const judge = createJudge({
    mode: 'local',
    llmCloud,
    llmLocal,
    memory,
    memoryReads: { recentLimit: 5, semanticLimit: 3, timeoutMs: 1500 },
    userId: 'u1',
    timeoutMs,
    logger,
    now: () => new Date('2026-12-05T15:00:00Z'),
    ...options,
  });
  return { judge, llmLocal, llmCloud, memory, getRecent, searchSemantic, warn, debug };
}

function makeUsage() {
  const onLLM = vi.fn<(call: LLMCallUsage) => void>();
  const finish = vi.fn(() => Promise.resolve());
  const forTurn = vi.fn<UsageMeter['forTurn']>(() => ({ onLLM, finish, meterTTS: (tts) => tts }));
  const usage: UsageMeter = { forTurn, report: () => Promise.resolve(), capStatus: () => 'under' };
  return { usage, forTurn, onLLM, finish };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('isYes', () => {
  it.each(['sí', 'Sí.', 'si', 'SÍ, claro', '  ¡«"Sí!»', 'si\u0301.'])('acepta %j', (text) => {
    expect(isYes(text)).toBe(true);
  });

  it.each(['no', '', 'quizá', 'sino', 'silencio', 'siempre', 'síñ', 'no, sí', 'si\u0301n'])(
    'rechaza %j',
    (text) => {
      expect(isYes(text)).toBe(false);
    },
  );
});

describe('juicio previo', () => {
  it('con none da el sí sin consultar y se puede cerrar', async () => {
    const ctx = setup({ mode: 'none' });

    await expect(ctx.judge.ask('silence')).resolves.toBe(true);
    expect(ctx.getRecent).not.toHaveBeenCalled();
    expect(ctx.searchSemantic).not.toHaveBeenCalled();
    expect(ctx.llmLocal.requests).toHaveLength(0);
    expect(ctx.llmCloud.requests).toHaveLength(0);

    ctx.judge.dispose();
    await expect(ctx.judge.ask('silence')).resolves.toBe(false);
  });

  it.each(['local', 'cloud'] as const)(
    'usa solo el modelo %s y devuelve su veredicto',
    async (mode) => {
      const ctx = setup({ mode });
      const [used, unused] =
        mode === 'local' ? [ctx.llmLocal, ctx.llmCloud] : [ctx.llmCloud, ctx.llmLocal];
      const yes = mode === 'local';

      await expect(ctx.judge.ask('silence')).resolves.toBe(yes);

      expect(used.requests).toMatchObject([
        { text: JUDGE_PROMPT, systemPrompt: JUDGE_SYSTEM_PROMPT, userId: 'u1' },
      ]);
      expect(used.requests[0]).not.toHaveProperty('allowSilent');
      expect(used.requests[0]?.context).toMatch(
        /^Datos del momento[^]*\n\nJuicio previo a un turno propio:\n- Motivo: hace rato que nadie dice nada\.$/,
      );
      expect(unused.requests).toHaveLength(0);
      expect(ctx.debug).toHaveBeenCalledTimes(1);
      expect(ctx.debug).toHaveBeenCalledWith(expect.any(String), { kind: 'silence', yes });
    },
  );

  it('reúne la memoria reciente, el momento y los últimos comentarios propios', async () => {
    const ctx = setup();
    const timestamp = '2026-12-05T14:00:00Z';
    ctx.memory.saved.push(
      { id: 'user', role: 'user', text: 'Hola', userId: 'u1', timestamp },
      { id: 'reply', role: 'assistant', text: 'Qué tal', userId: 'u1', timestamp },
      {
        id: 'first',
        role: 'assistant',
        text: 'Mira las nubes',
        userId: 'u1',
        timestamp,
        metadata: { origin: 'shiro' },
      },
      {
        id: 'second',
        role: 'assistant',
        text: 'Ya llueve',
        userId: 'u1',
        timestamp,
        metadata: { origin: 'shiro' },
      },
    );

    await ctx.judge.ask('silence');

    const [recent, moment, judgment] = ctx.llmLocal.requests[0]?.context?.split('\n\n') ?? [];
    expect(recent).toContain('Shiro (por su cuenta): Mira las nubes');
    expect(moment).toContain('Último mensaje del usuario: hace 1 hora.');
    expect(judgment).toBe(
      'Juicio previo a un turno propio:\n- Motivo: hace rato que nadie dice nada.\n' +
        '- Lo último que dijo por su cuenta: «Mira las nubes»; «Ya llueve».',
    );
    expect(ctx.searchSemantic).not.toHaveBeenCalled();
  });

  it('devuelve no y avisa si falla el modelo', async () => {
    const meter = makeUsage();
    const ctx = setup({ usage: meter.usage });
    const err = new Error('modelo caído');
    vi.spyOn(ctx.llmLocal, 'generate').mockRejectedValueOnce(err);

    await expect(ctx.judge.ask('silence')).resolves.toBe(false);

    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(ctx.warn).toHaveBeenCalledWith(expect.any(String), { err, kind: 'silence' });
    expect(meter.finish).toHaveBeenCalledTimes(1);
  });

  it('deja acabar una consulta tardía y contabiliza su gasto', async () => {
    vi.useFakeTimers();
    const meter = makeUsage();
    const ctx = setup({ usage: meter.usage });
    const late = deferred<LLMResponse>();
    const generate = vi.spyOn(ctx.llmLocal, 'generate').mockReturnValueOnce(late.promise);
    const ask = ctx.judge.ask('silence');
    await vi.advanceTimersByTimeAsync(0);

    const request = generate.mock.calls[0]?.[0];
    expect(request?.signal?.aborted).toBe(false);
    expect(meter.forTurn).toHaveBeenCalledWith('shiro');

    await vi.advanceTimersByTimeAsync(timeoutMs);
    await expect(ask).resolves.toBe(false);
    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(request?.signal?.aborted).toBe(false);
    await expect(ctx.judge.ask('silence')).resolves.toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(meter.finish).not.toHaveBeenCalled();

    const call = { provider: 'ollama', model: 'local', inputTokens: 10, outputTokens: 1 };
    request?.onUsage?.(call);
    late.resolve({ text: 'sí' });
    await vi.advanceTimersByTimeAsync(0);
    expect(meter.onLLM).toHaveBeenCalledWith(call);
    expect(meter.finish).toHaveBeenCalledTimes(1);

    await expect(ctx.judge.ask('silence')).resolves.toBe(true);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(meter.finish).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('corta la señal al cerrar y descarta cualquier respuesta posterior', async () => {
    vi.useFakeTimers();
    const ctx = setup();
    const answer = deferred<LLMResponse>();
    const generate = vi.spyOn(ctx.llmLocal, 'generate').mockReturnValueOnce(answer.promise);
    const ask = ctx.judge.ask('silence');
    await vi.advanceTimersByTimeAsync(0);
    const signal = generate.mock.calls[0]?.[0].signal;

    ctx.judge.dispose();

    expect(signal?.aborted).toBe(true);
    await expect(ask).resolves.toBe(false);
    answer.resolve({ text: 'sí' });
    await expect(ctx.judge.ask('silence')).resolves.toBe(false);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(ctx.getRecent).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
