/** El juicio barato de un disparo espontáneo (ADR 0036 §5 y §9). */

import type { LLMCallUsage, LLMResponse, Note } from '@proyecto-shiro/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createJudge,
  isYes,
  JUDGE_NOTE_PROMPT,
  JUDGE_NOTE_SYSTEM_PROMPT,
  JUDGE_OPINION_PROMPT,
  JUDGE_OPINION_SYSTEM_PROMPT,
  JUDGE_PROMPT,
  JUDGE_SYSTEM_PROMPT,
  type JudgeOptions,
} from '../../../src/initiative/judge.js';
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
const timeoutMs = 100;

function setup(options: Partial<Pick<JudgeOptions, 'mode' | 'usage' | 'senseLines'>> = {}) {
  const logger = makeLogger();
  const child = makeLogger();
  const warn = vi.spyOn(child, 'warn');
  const debug = vi.spyOn(child, 'debug');
  const info = vi.spyOn(child, 'info');
  const error = vi.spyOn(child, 'error');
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
  return { judge, llmLocal, llmCloud, memory, getRecent, searchSemantic, warn, debug, info, error };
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

describe('veredicto', () => {
  it.each([
    ['local', 'yes'],
    ['cloud', 'no'],
    ['none', 'yes'],
  ] as const)('devuelve %s como %s', async (mode, expected) => {
    const ctx = setup({ mode });
    await expect(ctx.judge.verdict('silence')).resolves.toBe(expected);
    if (mode === 'none') expect(ctx.getRecent).not.toHaveBeenCalled();
  });

  it('distingue el plazo agotado, la consulta en marcha y el cierre', async () => {
    vi.useFakeTimers();
    const ctx = setup();
    const answer = deferred<LLMResponse>();
    const generate = vi.spyOn(ctx.llmLocal, 'generate').mockReturnValueOnce(answer.promise);
    const pending = ctx.judge.verdict('silence');
    await vi.advanceTimersByTimeAsync(0);
    await expect(ctx.judge.verdict('return')).resolves.toBe('unavailable');
    expect(generate).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(timeoutMs);
    await expect(pending).resolves.toBe('unavailable');
    expect(generate.mock.calls[0]?.[0].signal?.aborted).toBe(false);
    answer.resolve({ text: 'sí' });
    await vi.advanceTimersByTimeAsync(0);

    const second = deferred<LLMResponse>();
    generate.mockReturnValueOnce(second.promise);
    const aborted = ctx.judge.verdict('silence');
    await vi.advanceTimersByTimeAsync(0);
    ctx.judge.dispose();
    await expect(aborted).resolves.toBe('unavailable');
    await expect(ctx.judge.verdict('silence')).resolves.toBe('unavailable');
    second.resolve({ text: 'sí' });
  });

  it('para opinar pregunta si tiene algo propio que decir, y para el silencio, lo de siempre', async () => {
    const ctx = setup();
    await expect(ctx.judge.verdict('opinion')).resolves.toBe('yes');
    await expect(ctx.judge.verdict('silence')).resolves.toBe('yes');
    expect(ctx.llmLocal.requests).toMatchObject([
      { text: JUDGE_OPINION_PROMPT, systemPrompt: JUDGE_OPINION_SYSTEM_PROMPT },
      { text: JUDGE_PROMPT, systemPrompt: JUDGE_SYSTEM_PROMPT },
    ]);
    expect(JUDGE_OPINION_PROMPT).not.toBe(JUDGE_PROMPT);
    expect(ctx.llmLocal.requests[0]?.context).toContain(
      '- Motivo: la conversación se ha parado hace unos minutos.',
    );
    expect(ctx.debug).toHaveBeenCalledWith(expect.any(String), { kind: 'opinion', yes: true });
  });

  it('pregunta por el apunte y no deja su texto en el log', async () => {
    const ctx = setup();
    const motive = { occasion: 'greeting', note } as const;
    await expect(ctx.judge.verdict(motive)).resolves.toBe('yes');
    expect(ctx.llmLocal.requests).toMatchObject([
      { text: JUDGE_NOTE_PROMPT, systemPrompt: JUDGE_NOTE_SYSTEM_PROMPT },
    ]);
    expect(ctx.llmLocal.requests[0]?.context).toContain(
      '- Motivo: el usuario acaba de abrir la app.\n- Apunte que Shiro quiere sacar ahora: Tema: Iba a probar la voz nueva',
    );
    expect(ctx.debug).toHaveBeenCalledWith(expect.any(String), { kind: 'topic', yes: true });

    const err = new Error('modelo caído');
    vi.spyOn(ctx.llmLocal, 'generate').mockRejectedValueOnce(err);
    await expect(ctx.judge.verdict(motive)).resolves.toBe('unavailable');
    expect(ctx.warn).toHaveBeenCalledWith(expect.any(String), { err, kind: 'topic' });
    for (const log of [ctx.debug, ctx.info, ctx.warn, ctx.error]) {
      expect(log.mock.calls.flat(Infinity).map(String).join(' ')).not.toContain(note.text);
      expect(JSON.stringify(log.mock.calls)).not.toContain(note.text);
    }
  });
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

  it('la pregunta lleva lo que saben los sentidos, con los datos del momento (ADR 0038 §9)', async () => {
    const senseLines = vi.fn(() => ['En el equipo del usuario: tiene delante Zoom (una llamada).']);
    const ctx = setup({ senseLines });

    await ctx.judge.ask('silence');

    const blocks = ctx.llmLocal.requests[0]?.context?.split('\n\n') ?? [];
    const moment = blocks.find((block) => block.startsWith('Datos del momento'));
    expect(
      moment?.endsWith('\n- En el equipo del usuario: tiene delante Zoom (una llamada).'),
    ).toBe(true);
    expect(senseLines).toHaveBeenCalledOnce();
  });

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
