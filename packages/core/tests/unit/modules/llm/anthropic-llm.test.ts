import Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../../../src/core/event-bus.js';
import { Logger } from '../../../../src/core/logger.js';
import {
  AnthropicLLM,
  AnthropicLLMConfigSchema,
  AnthropicLLMError,
} from '../../../../src/modules/llm/anthropic-llm.js';
import type { ModuleDeps } from '../../../../src/core/module-loader.js';
import { classifyTurnFailure } from '../../../../src/types/turn-failure.js';

function makeDeps(): ModuleDeps {
  const logger = new Logger('error', { module: 'test' });
  return { logger, bus: new EventBus({ logger }) };
}

/**
 * Mock parcial del cliente del SDK. Solo simulamos `messages.create`
 * que es lo único que AnthropicLLM invoca.
 */
function makeMockClient(mockCreate: ReturnType<typeof vi.fn>): Anthropic {
  return {
    messages: { create: mockCreate },
  } as unknown as Anthropic;
}

/** Builder de un `Anthropic.Message` mínimo válido. */
function makeMockMessage(
  content: Anthropic.Message['content'],
  usage: Partial<Anthropic.Message['usage']> = {},
): Anthropic.Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-4-6',
    content,
    stop_reason: 'tool_use',
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 20,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      ...usage,
    },
  } as unknown as Anthropic.Message;
}

describe('AnthropicLLMConfigSchema', () => {
  it('rellena defaults razonables', () => {
    const cfg = AnthropicLLMConfigSchema.parse({});
    expect(cfg.model).toBe('claude-sonnet-4-6');
    expect(cfg.max_tokens).toBe(1024);
    expect(cfg.temperature).toBe(1.0);
  });

  it('acepta overrides explícitos', () => {
    const cfg = AnthropicLLMConfigSchema.parse({
      model: 'claude-opus-4-1',
      max_tokens: 2048,
      temperature: 0.3,
    });
    expect(cfg.model).toBe('claude-opus-4-1');
    expect(cfg.max_tokens).toBe(2048);
    expect(cfg.temperature).toBe(0.3);
  });

  it('rechaza temperature fuera de [0, 1]', () => {
    expect(() => AnthropicLLMConfigSchema.parse({ temperature: 1.5 })).toThrow();
    expect(() => AnthropicLLMConfigSchema.parse({ temperature: -0.1 })).toThrow();
  });

  it('rechaza max_tokens no positivo', () => {
    expect(() => AnthropicLLMConfigSchema.parse({ max_tokens: 0 })).toThrow();
    expect(() => AnthropicLLMConfigSchema.parse({ max_tokens: -1 })).toThrow();
  });
});

describe('AnthropicLLM', () => {
  let mockCreate: ReturnType<typeof vi.fn>;
  let mockClient: Anthropic;

  beforeEach(() => {
    mockCreate = vi.fn();
    mockClient = makeMockClient(mockCreate);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('id incluye el modelo', () => {
    const llm = new AnthropicLLM({ model: 'claude-sonnet-4-6' }, makeDeps(), {
      client: mockClient,
    });
    expect(llm.id).toBe('llm:anthropic:claude-sonnet-4-6');
  });

  it('constructor sin API key no lanza (solo warn) — bootstrap-friendly', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect(() => new AnthropicLLM({}, makeDeps())).not.toThrow();
  });

  it('generate lanza si no hay cliente disponible (sin API key)', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const llm = new AnthropicLLM({}, makeDeps());
    await expect(llm.generate({ text: 'hola' })).rejects.toBeInstanceOf(AnthropicLLMError);
  });

  it('sin API key, el error va etiquetado como falta de clave', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const llm = new AnthropicLLM({}, makeDeps());
    const options = { tools: [], executeTool: () => Promise.resolve({ ok: true, output: '' }) };
    await expect(llm.generate({ text: 'hola' })).rejects.toMatchObject({
      failureReason: 'missing-key',
    });
    await expect(llm.generateWithTools({ text: 'hola' }, options)).rejects.toMatchObject({
      failureReason: 'missing-key',
    });
  });

  describe('motivo del fallo con los errores reales del SDK', () => {
    /** Cuerpo de error como lo devuelve la API. */
    function apiError(status: number, message: string): unknown {
      const body = { type: 'error', error: { type: 'api_error', message } };
      return Anthropic.APIError.generate(status, body, undefined, {});
    }

    async function reasonOf(sdkError: unknown): Promise<string> {
      mockCreate.mockRejectedValue(sdkError);
      const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
      const err: unknown = await llm.generate({ text: 'hola' }).catch((e: unknown) => e);
      return classifyTurnFailure(err);
    }

    it('un tiempo límite del SDK es «timeout»', async () => {
      expect(await reasonOf(new Anthropic.APIConnectionTimeoutError())).toBe('timeout');
    });

    it('un fallo de conexión del SDK es «unavailable»', async () => {
      const err = new Anthropic.APIConnectionError({ message: 'Connection error.' });
      expect(await reasonOf(err)).toBe('unavailable');
    });

    it('el saldo agotado (un 400) es «quota»', async () => {
      const message = 'Your credit balance is too low to access the Anthropic API.';
      expect(await reasonOf(apiError(400, message))).toBe('quota');
    });

    it('otro 400 sigue siendo «unknown»', async () => {
      expect(await reasonOf(apiError(400, 'messages: field required'))).toBe('unknown');
    });

    it.each([
      [401, 'auth'],
      [403, 'auth'],
      [404, 'model-missing'],
      [429, 'quota'],
      [529, 'unavailable'],
    ] as const)('un %i de la API es «%s»', async (status, reason) => {
      expect(await reasonOf(apiError(status, 'detalle'))).toBe(reason);
    });

    it('en el loop de herramientas, el tiempo límite también es «timeout»', async () => {
      mockCreate.mockRejectedValue(new Anthropic.APIConnectionTimeoutError());
      const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
      const options = { tools: [], executeTool: () => Promise.resolve({ ok: true, output: '' }) };
      const err: unknown = await llm
        .generateWithTools({ text: 'hola' }, options)
        .catch((e: unknown) => e);
      expect(classifyTurnFailure(err)).toBe('timeout');
    });
  });

  it('generate construye el request con tool_choice forzado', async () => {
    mockCreate.mockResolvedValue(
      makeMockMessage([
        {
          type: 'tool_use',
          id: 'tool_1',
          name: 'respond',
          input: { text: 'hola', emotion: 'divertida' },
        },
      ]),
    );

    const llm = new AnthropicLLM({ model: 'claude-sonnet-4-6' }, makeDeps(), {
      client: mockClient,
    });
    await llm.generate({ text: 'hola Shiro', systemPrompt: 'Eres Shiro.' });

    expect(mockCreate).toHaveBeenCalledOnce();
    const args = mockCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(args.model).toBe('claude-sonnet-4-6');
    expect(args.system).toBe('Eres Shiro.');
    expect(args.messages).toEqual([{ role: 'user', content: 'hola Shiro' }]);
    expect(args.tool_choice).toEqual({ type: 'tool', name: 'respond' });
    expect(Array.isArray(args.tools)).toBe(true);
  });

  it('generate omite system si no se pasa systemPrompt', async () => {
    mockCreate.mockResolvedValue(
      makeMockMessage([
        { type: 'tool_use', id: 't', name: 'respond', input: { text: 'hi', emotion: 'neutral' } },
      ]),
    );

    const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
    await llm.generate({ text: 'hola' });

    const args = mockCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(args.system).toBeUndefined();
  });

  it('generate combina systemPrompt + context en el campo `system`', async () => {
    mockCreate.mockResolvedValue(
      makeMockMessage([
        { type: 'tool_use', id: 't', name: 'respond', input: { text: 'hi', emotion: 'neutral' } },
      ]),
    );

    const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
    await llm.generate({
      text: 'hola',
      systemPrompt: 'Eres Shiro.',
      context: 'Ayer hablamos de música.',
    });

    const args = mockCreate.mock.calls[0]![0] as Record<string, unknown>;
    expect(args.system).toContain('Eres Shiro.');
    expect(args.system).toContain('Ayer hablamos de música.');
  });

  it('generate extrae text + emotion del tool_use block', async () => {
    mockCreate.mockResolvedValue(
      makeMockMessage(
        [
          {
            type: 'tool_use',
            id: 't',
            name: 'respond',
            input: { text: 'hola tú', emotion: 'divertida' },
          },
        ],
        {
          input_tokens: 50,
          output_tokens: 30,
          cache_creation_input_tokens: 4,
          cache_read_input_tokens: 6,
        },
      ),
    );

    const llm = new AnthropicLLM({ model: 'otro' }, makeDeps(), { client: mockClient });
    const onUsage = vi.fn();
    const result = await llm.generate({ text: 'hola', onUsage });

    expect(onUsage).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledWith({
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      inputTokens: 60,
      outputTokens: 30,
    });
    expect(result.text).toBe('hola tú');
    expect(result.emotion).toBe('divertida');
    expect(result.tokensUsed).toBe(80);
    await expect(llm.generate({ text: 'hola' })).resolves.toEqual(result);
  });

  it('generate conserva la respuesta si onUsage lanza', async () => {
    mockCreate.mockResolvedValue(makeMockMessage([]));
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
    const onUsage = vi.fn(() => {
      throw new Error('fallo del consumidor');
    });

    try {
      await expect(llm.generate({ text: 'hola', onUsage })).resolves.toMatchObject({
        tokensUsed: 30,
      });
      expect(onUsage).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith('falló el callback onUsage');
    } finally {
      warn.mockRestore();
    }
  });

  it('generate degrada a neutral si la emoción del tool_use no está en el enum', async () => {
    mockCreate.mockResolvedValue(
      makeMockMessage([
        {
          type: 'tool_use',
          id: 't',
          name: 'respond',
          input: { text: 'hi', emotion: 'euforia' },
        },
      ]),
    );

    const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
    const result = await llm.generate({ text: 'hola' });

    expect(result.text).toBe('hi');
    expect(result.emotion).toBe('neutral');
  });

  it('generate degrada al text block si no hay tool_use (fallback)', async () => {
    mockCreate.mockResolvedValue(
      makeMockMessage([{ type: 'text', text: 'algo sin formato', citations: null }]),
    );

    const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
    const result = await llm.generate({ text: 'hola' });

    expect(result.text).toBe('algo sin formato');
    expect(result.emotion).toBe('neutral');
  });

  it('generate devuelve text vacío si no hay ningún bloque útil', async () => {
    mockCreate.mockResolvedValue(makeMockMessage([]));

    const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
    const result = await llm.generate({ text: 'hola' });

    expect(result.text).toBe('');
    expect(result.emotion).toBe('neutral');
  });

  it('generate envuelve errores del SDK en AnthropicLLMError', async () => {
    mockCreate.mockRejectedValue(new Error('API rate limit'));

    const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
    await expect(llm.generate({ text: 'hola' })).rejects.toBeInstanceOf(AnthropicLLMError);
  });

  describe('callar (ADR 0036 §7)', () => {
    let llm: AnthropicLLM;

    beforeEach(() => {
      llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
    });

    function respond(input: Record<string, unknown>): void {
      mockCreate.mockResolvedValue(
        makeMockMessage([{ type: 'tool_use', id: 'toolu_test', name: 'respond', input }]),
      );
    }

    it('si la petición no lo pide, no ofrece callar e ignora un silent que llegue', async () => {
      respond({ text: 'Hola', emotion: 'neutral', silent: true });

      const response = await llm.generate({ text: 'Hola' });

      expect(mockCreate.mock.calls[0]?.[0]).not.toHaveProperty(
        'tools.0.input_schema.properties.silent',
      );
      expect(response).not.toHaveProperty('silent');
    });

    it('con allowSilent ofrece silent, sin exigirlo', async () => {
      respond({ text: 'Hola', emotion: 'neutral' });

      await llm.generate({ text: 'Hola', allowSilent: true });

      const request: unknown = mockCreate.mock.calls[0]?.[0];
      expect(request).toHaveProperty('tools.0.input_schema.properties.silent.type', 'boolean');
      expect(request).toHaveProperty('tools.0.input_schema.required', ['text', 'emotion']);
    });

    it('con allowSilent, si el modelo elige callar, la respuesta lo dice', async () => {
      respond({ text: '', emotion: 'neutral', silent: true });

      expect(await llm.generate({ text: 'Hola', allowSilent: true })).toHaveProperty(
        'silent',
        true,
      );
    });

    it.each([{}, { silent: false }, { silent: 'true' }, { silent: 1 }])(
      'con allowSilent, %j no es callar',
      async (input) => {
        respond({ text: 'Hola', emotion: 'neutral', ...input });

        expect(await llm.generate({ text: 'Hola', allowSilent: true })).not.toHaveProperty(
          'silent',
        );
      },
    );

    it('una respuesta sin tool_use válido nunca es callar', async () => {
      mockCreate.mockResolvedValue(
        makeMockMessage([{ type: 'text', text: 'Hola', citations: null }]),
      );

      const response = await llm.generate({ text: 'Hola', allowSilent: true });

      expect(response.text).toBe('Hola');
      expect(response).not.toHaveProperty('silent');
    });

    it('el bucle de herramientas no ofrece callar ni atiende a silent', async () => {
      respond({ text: 'Hola', emotion: 'neutral', silent: true });

      const response = await llm.generateWithTools(
        { text: 'Hola', allowSilent: true },
        { tools: [], executeTool: vi.fn() },
      );

      expect(mockCreate.mock.calls[0]?.[0]).not.toHaveProperty(
        'tools.0.input_schema.properties.silent',
      );
      expect(response).not.toHaveProperty('silent');
    });
  });

  describe('generateWithTools (loop tool-use)', () => {
    const toolDef = {
      name: 'fs_read',
      description: 'Lee un archivo',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    };

    function toolUse(id: string, name: string, input: Record<string, unknown>): Anthropic.Message {
      return makeMockMessage([
        { type: 'tool_use', id, name, input },
      ] as Anthropic.Message['content']);
    }

    it('ejecuta una tool real y cierra con respond', async () => {
      mockCreate
        .mockResolvedValueOnce(toolUse('tu_1', 'fs_read', { path: 'notas.txt' }))
        .mockResolvedValueOnce(
          toolUse('tu_2', 'respond', { text: 'dice hola', emotion: 'divertida' }),
        );
      const executeTool = vi.fn(() => Promise.resolve({ ok: true, output: 'hola' }));
      const onUsage = vi.fn();

      const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
      const result = await llm.generateWithTools(
        { text: 'lee notas.txt', onUsage },
        { tools: [toolDef], executeTool },
      );

      expect(executeTool).toHaveBeenCalledWith('fs_read', { path: 'notas.txt' });
      expect(mockCreate).toHaveBeenCalledTimes(2);
      expect(onUsage).toHaveBeenCalledTimes(2);
      expect(result.tokensUsed).toBe(60);
      expect(result.text).toBe('dice hola');
      expect(result.emotion).toBe('divertida');
    });

    it('avisa del consumo de la primera vuelta antes de que falle la segunda', async () => {
      const onUsage = vi.fn();
      mockCreate
        .mockResolvedValueOnce(toolUse('tu_1', 'fs_read', { path: 'notas.txt' }))
        .mockImplementationOnce(() => {
          expect(onUsage).toHaveBeenCalledOnce();
          return Promise.reject(new Error('fallo de la segunda vuelta'));
        });
      const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
      const executeTool = vi.fn(() => Promise.resolve({ ok: true, output: 'hola' }));

      await expect(
        llm.generateWithTools(
          { text: 'lee notas.txt', onUsage },
          { tools: [toolDef], executeTool },
        ),
      ).rejects.toHaveProperty('cause.message', 'fallo de la segunda vuelta');
      expect(onUsage).toHaveBeenCalledOnce();
    });

    it('responde directo (respond) sin usar tools', async () => {
      mockCreate.mockResolvedValueOnce(
        toolUse('tu_1', 'respond', { text: 'hola', emotion: 'neutral' }),
      );
      const executeTool = vi.fn(() => Promise.resolve({ ok: true, output: '' }));

      const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
      const result = await llm.generateWithTools(
        { text: 'hola' },
        { tools: [toolDef], executeTool },
      );

      expect(executeTool).not.toHaveBeenCalled();
      expect(result.text).toBe('hola');
    });

    it('corta en maxRounds si el modelo nunca llama respond', async () => {
      mockCreate.mockResolvedValue(toolUse('tu_x', 'fs_read', { path: 'x' }));
      const executeTool = vi.fn(() => Promise.resolve({ ok: true, output: 'x' }));

      const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
      const result = await llm.generateWithTools(
        { text: 'loop' },
        { tools: [toolDef], executeTool, maxRounds: 2 },
      );

      expect(mockCreate).toHaveBeenCalledTimes(2);
      expect(result.text).toContain('no pude completar');
    });

    it('usa options.maxTokens en la llamada al SDK (override del default del chat)', async () => {
      mockCreate.mockResolvedValueOnce(
        toolUse('tu_1', 'respond', { text: 'ok', emotion: 'neutral' }),
      );
      const executeTool = vi.fn(() => Promise.resolve({ ok: true, output: '' }));
      const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
      await llm.generateWithTools(
        { text: 'x' },
        { tools: [toolDef], executeTool, maxTokens: 16_384 },
      );
      expect((mockCreate.mock.calls[0]?.[0] as { max_tokens: number }).max_tokens).toBe(16_384);
    });

    it('sin maxTokens usa el default de la config (1024)', async () => {
      mockCreate.mockResolvedValueOnce(
        toolUse('tu_1', 'respond', { text: 'ok', emotion: 'neutral' }),
      );
      const executeTool = vi.fn(() => Promise.resolve({ ok: true, output: '' }));
      const llm = new AnthropicLLM({}, makeDeps(), { client: mockClient });
      await llm.generateWithTools({ text: 'x' }, { tools: [toolDef], executeTool });
      expect((mockCreate.mock.calls[0]?.[0] as { max_tokens: number }).max_tokens).toBe(1024);
    });
  });
});

describe('AnthropicLLM — tope de tiempo de cada llamada', () => {
  const noTools = { tools: [], executeTool: () => Promise.resolve({ ok: true, output: '' }) };

  /** Una API que no contesta: la llamada solo acaba si se la cortan. */
  function hangingClient(): Anthropic {
    const create: ReturnType<typeof vi.fn> = vi.fn();
    create.mockImplementation(
      (_params: unknown, options?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            reject(new Anthropic.APIUserAbortError());
          });
        }),
    );
    return makeMockClient(create);
  }

  /** Lanza la llamada y dice si ya acabó, sin esperarla. */
  function track(call: Promise<unknown>): { done: () => boolean; failure: Promise<unknown> } {
    let settled = false;
    const failure = call
      .catch((err: unknown) => err)
      .finally(() => {
        settled = true;
      });
    return { done: () => settled, failure };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('por defecto, cada llamada tiene dos minutos', () => {
    expect(AnthropicLLMConfigSchema.parse({}).timeout_ms).toBe(120_000);
  });

  it('si la API no contesta a tiempo, corta la llamada y el motivo es «timeout»', async () => {
    vi.useFakeTimers();
    const llm = new AnthropicLLM({ timeout_ms: 5_000 }, makeDeps(), { client: hangingClient() });

    const call = track(llm.generate({ text: 'hola' }));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(call.done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const err = await call.failure;
    expect(err).toBeInstanceOf(AnthropicLLMError);
    expect(classifyTurnFailure(err)).toBe('timeout');
  });

  it('en el loop de herramientas, cada vuelta tiene su tope', async () => {
    vi.useFakeTimers();
    const llm = new AnthropicLLM({ timeout_ms: 5_000 }, makeDeps(), { client: hangingClient() });

    const call = track(llm.generateWithTools({ text: 'hola' }, noTools));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(classifyTurnFailure(await call.failure)).toBe('timeout');
  });

  it('una llamada que pide más tokens tiene más tiempo, en proporción', async () => {
    vi.useFakeTimers();
    const llm = new AnthropicLLM({ timeout_ms: 5_000, max_tokens: 1_000 }, makeDeps(), {
      client: hangingClient(),
    });

    // Cuatro veces los tokens de la config: cuatro veces el tope.
    const call = track(llm.generateWithTools({ text: 'x' }, { ...noTools, maxTokens: 4_000 }));
    await vi.advanceTimersByTimeAsync(19_999);
    expect(call.done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(classifyTurnFailure(await call.failure)).toBe('timeout');
  });

  it('el tope se cumple aunque la llamada cortada tarde en soltarse', async () => {
    vi.useFakeTimers();
    // El SDK, si está esperando para reintentar, no mira la señal hasta que
    // acaba la espera: aquí la llamada no acaba nunca.
    const create: ReturnType<typeof vi.fn> = vi.fn();
    create.mockImplementation(() => new Promise(() => undefined));
    const llm = new AnthropicLLM({ timeout_ms: 5_000 }, makeDeps(), {
      client: makeMockClient(create),
    });

    const call = track(llm.generate({ text: 'hola' }));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(call.done()).toBe(true);
    expect(classifyTurnFailure(await call.failure)).toBe('timeout');
  });

  it('un tope mayor de lo que admite un temporizador no corta la llamada al instante', async () => {
    vi.useFakeTimers();
    // 2 000 000 s por cuatro veces los tokens pasa de 2^31 ms: un
    // temporizador con ese retraso se dispara al milisegundo.
    const llm = new AnthropicLLM({ timeout_ms: 2_000_000_000, max_tokens: 1_000 }, makeDeps(), {
      client: hangingClient(),
    });

    const call = track(llm.generateWithTools({ text: 'x' }, { ...noTools, maxTokens: 4_000 }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(call.done()).toBe(false);

    await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(classifyTurnFailure(await call.failure)).toBe('timeout');
  });

  it('una llamada que falla tampoco deja el temporizador puesto', async () => {
    vi.useFakeTimers();
    const create: ReturnType<typeof vi.fn> = vi.fn();
    create.mockRejectedValue(new Error('boom'));
    const llm = new AnthropicLLM({}, makeDeps(), { client: makeMockClient(create) });

    await expect(llm.generate({ text: 'hola' })).rejects.toBeInstanceOf(AnthropicLLMError);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('una llamada que contesta a tiempo no deja el temporizador puesto', async () => {
    vi.useFakeTimers();
    const create: ReturnType<typeof vi.fn> = vi.fn();
    create.mockResolvedValue(
      makeMockMessage([
        {
          type: 'tool_use',
          id: 'tu_1',
          name: 'respond',
          input: { text: 'ok', emotion: 'neutral' },
        },
      ] as Anthropic.Message['content']),
    );
    const llm = new AnthropicLLM({}, makeDeps(), { client: makeMockClient(create) });

    await llm.generate({ text: 'hola' });

    expect(create.mock.calls[0]?.[1]).toMatchObject({
      signal: expect.any(AbortSignal) as AbortSignal,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('cortar la llamada desde fuera (ADR 0036 §2)', () => {
    const respond = (): Anthropic.Message =>
      makeMockMessage([
        {
          type: 'tool_use',
          id: 'tu_r',
          name: 'respond',
          input: { text: 'ok', emotion: 'neutral' },
        },
      ] as Anthropic.Message['content']);

    it('con la señal ya disparada no llega a llamar a la API', async () => {
      const create: ReturnType<typeof vi.fn> = vi.fn();
      const llm = new AnthropicLLM({}, makeDeps(), { client: makeMockClient(create) });

      const err: unknown = await llm
        .generate({ text: 'hola', signal: AbortSignal.abort() })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AnthropicLLMError);
      expect(create).not.toHaveBeenCalled();
    });

    it('si la señal se dispara con la llamada en marcha, corta la del SDK y falla en el acto', async () => {
      vi.useFakeTimers();
      const create: ReturnType<typeof vi.fn> = vi.fn();
      let deliver: (message: Anthropic.Message) => void = () => undefined;
      const response = new Promise<Anthropic.Message>((resolve) => {
        deliver = resolve;
      });
      create.mockReturnValue(response);
      const llm = new AnthropicLLM({}, makeDeps(), { client: makeMockClient(create) });
      const cancel = new AbortController();
      const onUsage = vi.fn();

      const call = track(llm.generate({ text: 'hola', signal: cancel.signal, onUsage }));
      expect(create).toHaveBeenCalledTimes(1);
      cancel.abort();
      await vi.advanceTimersByTimeAsync(0);

      expect(call.done()).toBe(true);
      const err = await call.failure;
      expect(err).toBeInstanceOf(AnthropicLLMError);
      expect(classifyTurnFailure(err)).toBe('unknown');
      const sent = create.mock.calls[0]?.[1] as { signal: AbortSignal };
      expect(sent.signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(onUsage).not.toHaveBeenCalled();

      deliver(respond());
      await response;
      expect(onUsage).toHaveBeenCalledOnce();
    });

    it('una llamada que contesta deja de escuchar la señal', async () => {
      const create: ReturnType<typeof vi.fn> = vi.fn();
      create.mockResolvedValue(respond());
      const llm = new AnthropicLLM({}, makeDeps(), { client: makeMockClient(create) });
      const cancel = new AbortController();
      const add = vi.spyOn(cancel.signal, 'addEventListener');
      const remove = vi.spyOn(cancel.signal, 'removeEventListener');

      await llm.generate({ text: 'hola', signal: cancel.signal });

      expect(add).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]?.[1]);
    });

    it('si la señal sigue sin dispararse, el tope cuenta como tiempo agotado', async () => {
      vi.useFakeTimers();
      const llm = new AnthropicLLM({ timeout_ms: 5_000 }, makeDeps(), { client: hangingClient() });
      const cancel = new AbortController();

      const call = track(llm.generate({ text: 'hola', signal: cancel.signal }));
      await vi.advanceTimersByTimeAsync(5_000);

      expect(cancel.signal.aborted).toBe(false);
      expect(classifyTurnFailure(await call.failure)).toBe('timeout');
    });

    it.each([
      { maxRounds: 1, outcome: 'rechaza en la última vuelta' },
      { maxRounds: 2, outcome: 'no vuelve a llamar a la API' },
    ])('si el corte llega durante la única herramienta, $outcome', async ({ maxRounds }) => {
      const cancel = new AbortController();
      const create: ReturnType<typeof vi.fn> = vi.fn();
      create.mockResolvedValue(
        makeMockMessage([
          { type: 'tool_use', id: 'tu_1', name: 'fs_read', input: { path: 'a.txt' } },
        ] as Anthropic.Message['content']),
      );
      const executeTool = vi.fn(() => {
        cancel.abort();
        return Promise.resolve({ ok: true, output: 'contenido' });
      });
      const llm = new AnthropicLLM({}, makeDeps(), { client: makeMockClient(create) });

      const err: unknown = await llm
        .generateWithTools(
          { text: 'lee el archivo', signal: cancel.signal },
          {
            tools: [
              { name: 'fs_read', description: 'Lee un archivo', inputSchema: { type: 'object' } },
            ],
            executeTool,
            maxRounds,
          },
        )
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AnthropicLLMError);
      expect((err as AnthropicLLMError).cause).toBeUndefined();
      expect((err as AnthropicLLMError).failureReason).toBeUndefined();
      expect(executeTool).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(1);
    });

    it('en el loop de herramientas, tras el corte no empieza otra herramienta ni otra vuelta', async () => {
      const cancel = new AbortController();
      const create: ReturnType<typeof vi.fn> = vi.fn();
      // Una vuelta que pide dos herramientas; la segunda ya no debe empezar.
      create.mockResolvedValueOnce(
        makeMockMessage([
          { type: 'tool_use', id: 'tu_1', name: 'fs_read', input: { path: 'a.txt' } },
          { type: 'tool_use', id: 'tu_2', name: 'fs_read', input: { path: 'b.txt' } },
        ] as Anthropic.Message['content']),
      );
      create.mockResolvedValue(respond());
      // La primera herramienta termina, aunque el corte llegue mientras corre.
      const executeTool = vi.fn(() => {
        cancel.abort();
        return Promise.resolve({ ok: true, output: 'contenido' });
      });
      const llm = new AnthropicLLM({}, makeDeps(), { client: makeMockClient(create) });

      const err: unknown = await llm
        .generateWithTools(
          { text: 'lee los dos', signal: cancel.signal },
          {
            tools: [
              { name: 'fs_read', description: 'Lee un archivo', inputSchema: { type: 'object' } },
            ],
            executeTool,
          },
        )
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AnthropicLLMError);
      expect(executeTool).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(1);
    });
  });
});
