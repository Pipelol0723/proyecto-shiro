import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../../../../src/core/logger.js';
import {
  OllamaLLM,
  OllamaLLMConfigSchema,
  OllamaLLMError,
} from '../../../../src/modules/llm/ollama-llm.js';
import {
  DEFAULT_OLLAMA_KEEP_ALIVE,
  DEFAULT_OLLAMA_NUM_CTX,
} from '../../../../src/modules/llm/ollama-options.js';
import type { ModuleDeps } from '../../../../src/core/module-loader.js';
import { EventBus } from '../../../../src/core/event-bus.js';
import { classifyTurnFailure } from '../../../../src/types/turn-failure.js';

function makeDeps(): ModuleDeps {
  const logger = new Logger('error', { module: 'test' });
  return { logger, bus: new EventBus({ logger }) };
}

/** Stub mínimo de Response — cubre solo lo que `OllamaLLM.generate` lee. */
function mockResponse(
  body: unknown,
  init: { status?: number; statusText?: string; ok?: boolean } = {},
): Response {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    statusText: init.statusText ?? 'OK',
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  } as Response;
}

describe('OllamaLLMConfigSchema', () => {
  it('rechaza config sin model', () => {
    expect(() => OllamaLLMConfigSchema.parse({})).toThrow();
  });

  it('rellena host y temperature con defaults', () => {
    const cfg = OllamaLLMConfigSchema.parse({ model: 'qwen2.5:3b' });
    expect(cfg.host).toBe('http://localhost:11434');
    expect(cfg.temperature).toBe(0.7);
    expect(cfg.timeoutMs).toBe(60_000);
  });

  it('rechaza temperature fuera de [0, 2]', () => {
    expect(() => OllamaLLMConfigSchema.parse({ model: 'x', temperature: 3 })).toThrow();
  });

  it('rechaza host que no es URL válida', () => {
    expect(() => OllamaLLMConfigSchema.parse({ model: 'x', host: 'no-url' })).toThrow();
  });

  it.each([-1, 1.5, 1000, null])('rechaza numGpu con valor %s', (numGpu) => {
    expect(() => OllamaLLMConfigSchema.parse({ model: 'x', numGpu })).toThrow();
  });
});

describe('OllamaLLM', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('constructor lanza OllamaLLMError con config inválida', () => {
    expect(() => new OllamaLLM({}, makeDeps())).toThrow(OllamaLLMError);
  });

  it('id incluye el nombre del modelo', () => {
    const llm = new OllamaLLM({ model: 'qwen2.5:3b' }, makeDeps());
    expect(llm.id).toBe('llm:ollama:qwen2.5:3b');
  });

  it('generate llama al endpoint /api/chat con el body esperado', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: '{"text":"hola","emotion":"divertida"}' },
        done: true,
        eval_count: 42,
      }),
    );

    const llm = new OllamaLLM({ model: 'qwen2.5:3b', host: 'http://x:1234' }, makeDeps());
    await llm.generate({ text: 'hola Shiro', systemPrompt: 'Eres Shiro.' });

    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('http://x:1234/api/chat');
    expect(init?.method).toBe('POST');
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(body.model).toBe('qwen2.5:3b');
    expect(body.stream).toBe(false);
    expect(body.format).toMatchObject({
      type: 'object',
      required: ['text', 'emotion'],
    });
  });

  it('generate construye messages con system + user cuando hay systemPrompt', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: '{"text":"hi","emotion":"neutral"}' },
        done: true,
      }),
    );

    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    await llm.generate({ text: 'hola', systemPrompt: 'Eres X.' });

    const [, init] = fetchSpy.mock.calls[0]!;
    const body = JSON.parse(init?.body as string) as {
      messages: { role: string; content: string }[];
    };
    expect(body.messages).toEqual([
      { role: 'system', content: 'Eres X.' },
      { role: 'user', content: 'hola' },
    ]);
  });

  it('generate omite el system message si no se pasa systemPrompt', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: '{"text":"hi","emotion":"neutral"}' },
        done: true,
      }),
    );

    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    await llm.generate({ text: 'hola' });

    const [, init] = fetchSpy.mock.calls[0]!;
    const body = JSON.parse(init?.body as string) as {
      messages: { role: string; content: string }[];
    };
    expect(body.messages).toEqual([{ role: 'user', content: 'hola' }]);
  });

  it('generate añade context como mensaje system adicional', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: '{"text":"hi","emotion":"neutral"}' },
        done: true,
      }),
    );

    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    await llm.generate({
      text: 'hola',
      systemPrompt: 'A',
      context: 'Historial: ayer hablamos de música.',
    });

    const [, init] = fetchSpy.mock.calls[0]!;
    const body = JSON.parse(init?.body as string) as {
      messages: { role: string; content: string }[];
    };
    expect(body.messages).toHaveLength(3);
    expect(body.messages[0]?.role).toBe('system');
    expect(body.messages[1]?.role).toBe('system');
    expect(body.messages[1]?.content).toContain('ayer hablamos');
  });

  it('generate parsea correctamente una respuesta válida', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: '{"text":"hola tú","emotion":"divertida"}' },
        done: true,
        prompt_eval_count: 19,
        eval_count: 42,
      }),
    );

    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    const onUsage = vi.fn();
    const result = await llm.generate({ text: 'hola', onUsage });

    expect(onUsage).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledWith({
      provider: 'ollama',
      model: 'm',
      inputTokens: 19,
      outputTokens: 42,
    });
    expect(result.text).toBe('hola tú');
    expect(result.emotion).toBe('divertida');
    expect(result.tokensUsed).toBe(42);
  });

  it('generate no avisa de consumo si Ollama no devuelve recuentos', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({ message: { role: 'assistant', content: 'hola' }, done: true }),
    );
    const onUsage = vi.fn();
    const llm = new OllamaLLM({ model: 'm' }, makeDeps());

    await llm.generate({ text: 'hola', onUsage });

    expect(onUsage).not.toHaveBeenCalled();
  });

  it('avisa del recuento disponible aunque la respuesta no tenga mensaje', async () => {
    fetchSpy.mockResolvedValue(mockResponse({ done: true, prompt_eval_count: 19 }));
    const onUsage = vi.fn();
    const llm = new OllamaLLM({ model: 'm' }, makeDeps());

    await expect(llm.generate({ text: 'hola', onUsage })).rejects.toThrow('shape esperado');
    expect(onUsage).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledWith({
      provider: 'ollama',
      model: 'm',
      inputTokens: 19,
      outputTokens: 0,
    });
  });

  it('generate degrada a neutral si content no es JSON', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: 'esto no es JSON' },
        done: true,
      }),
    );

    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    const result = await llm.generate({ text: 'hola' });

    expect(result.text).toBe('esto no es JSON');
    expect(result.emotion).toBe('neutral');
  });

  it('generate degrada a neutral si la emoción es desconocida', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: '{"text":"hi","emotion":"euforia"}' },
        done: true,
      }),
    );

    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    const result = await llm.generate({ text: 'hola' });

    expect(result.text).toBe('hi');
    expect(result.emotion).toBe('neutral');
  });

  describe('callar (ADR 0036 §7)', () => {
    let llm: OllamaLLM;

    beforeEach(() => {
      llm = new OllamaLLM({ model: 'qwen2.5:3b' }, makeDeps());
    });

    function respond(content: string, doneReason = 'stop'): void {
      fetchSpy.mockResolvedValue(
        mockResponse({
          message: { role: 'assistant', content },
          done: true,
          done_reason: doneReason,
        }),
      );
    }

    function requestBody(): unknown {
      const body = fetchSpy.mock.calls[0]?.[1]?.body;
      if (typeof body !== 'string') throw new Error('Falta el cuerpo JSON de la petición');
      return JSON.parse(body);
    }

    it('si la petición no lo pide, no ofrece callar e ignora un silent que llegue', async () => {
      respond('{"text":"Hola","emotion":"neutral","silent":true}');

      const response = await llm.generate({ text: 'Hola' });

      expect(requestBody()).not.toHaveProperty('format.properties.silent');
      expect(response).not.toHaveProperty('silent');
    });

    it('con allowSilent ofrece silent, sin exigirlo', async () => {
      respond('{"text":"Hola","emotion":"neutral"}');

      await llm.generate({ text: 'Hola', allowSilent: true });

      expect(requestBody()).toHaveProperty('format.properties.silent.type', 'boolean');
      expect(requestBody()).toHaveProperty('format.required', ['text', 'emotion']);
    });

    it('con allowSilent, si el modelo elige callar, la respuesta lo dice', async () => {
      respond('{"text":"","emotion":"neutral","silent":true}');

      expect(await llm.generate({ text: 'Hola', allowSilent: true })).toHaveProperty(
        'silent',
        true,
      );
    });

    it.each([{}, { silent: false }, { silent: 'true' }, { silent: 1 }])(
      'con allowSilent, %j no es callar',
      async (fields) => {
        respond(JSON.stringify({ text: 'Hola', emotion: 'neutral', ...fields }));

        expect(await llm.generate({ text: 'Hola', allowSilent: true })).not.toHaveProperty(
          'silent',
        );
      },
    );

    it.each(['Hola', 'null', 'true'])(
      'un contenido que no es un objeto JSON (%j) nunca es callar',
      async (content) => {
        respond(content);

        const response = await llm.generate({ text: 'Hola', allowSilent: true });

        expect(response.text).toBe(content);
        expect(response).not.toHaveProperty('silent');
      },
    );

    it('una respuesta cortada no es callar, aunque el JSON llegue entero', async () => {
      respond('{"text":"Hola","emotion":"neutral","silent":true}', 'length');

      const response = await llm.generate({ text: 'Hola', allowSilent: true });

      expect(response.text).toBe('Hola');
      expect(response).not.toHaveProperty('silent');
    });
  });

  it('generate lanza OllamaLLMError si fetch rechaza', async () => {
    fetchSpy.mockRejectedValue(new Error('ECONNREFUSED'));
    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    await expect(llm.generate({ text: 'hola' })).rejects.toBeInstanceOf(OllamaLLMError);
  });

  it('generate lanza OllamaLLMError con 5xx', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse(
        { error: 'model not found' },
        { ok: false, status: 500, statusText: 'Server Error' },
      ),
    );
    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    await expect(llm.generate({ text: 'hola' })).rejects.toBeInstanceOf(OllamaLLMError);
  });

  it('con una respuesta que no es 2xx, el error lleva el status', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse(
        { error: "model 'm' not found" },
        { ok: false, status: 404, statusText: 'Not Found' },
      ),
    );
    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    await expect(llm.generate({ text: 'hola' })).rejects.toMatchObject({ status: 404 });
  });

  it('generate lanza si la respuesta no tiene el shape esperado', async () => {
    fetchSpy.mockResolvedValue(mockResponse({ unexpected: 'shape' }));
    const llm = new OllamaLLM({ model: 'm' }, makeDeps());
    await expect(llm.generate({ text: 'hola' })).rejects.toBeInstanceOf(OllamaLLMError);
  });
});

// P-16, R-141: sin `keep_alive`, Ollama descarga el modelo a los 5 minutos y
// el siguiente turno paga la carga. Sin `num_ctx` explícito, cada llamada con
// otro tamaño de contexto recarga el modelo.
describe('OllamaLLM — opciones de Ollama (P-16)', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  interface SentBody {
    keep_alive?: unknown;
    think?: unknown;
    options: { temperature?: number; num_ctx?: number; num_predict?: number; num_gpu?: number };
  }

  async function sentBody(config: Record<string, unknown>): Promise<SentBody> {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: '{"text":"hi","emotion":"neutral"}' },
        done: true,
      }),
    );
    await new OllamaLLM({ model: 'm', ...config }, makeDeps()).generate({ text: 'hola' });
    const [, init] = fetchSpy.mock.calls[0]!;
    return JSON.parse(init?.body as string) as SentBody;
  }

  it('pide la respuesta sin razonamiento previo, salvo que la config lo active', async () => {
    // Un modelo que razona lo hace por defecto si no se le dice nada, y el
    // turno pasa de unos 3 s a más de 20.
    expect((await sentBody({})).think).toBe(false);
    fetchSpy.mockClear();
    expect((await sentBody({ think: true })).think).toBe(true);
  });

  it('pide a Ollama que mantenga el modelo cargado y fija contexto y longitud', async () => {
    const body = await sentBody({});

    expect(body.keep_alive).toBe(DEFAULT_OLLAMA_KEEP_ALIVE);
    expect(body.options.num_ctx).toBe(DEFAULT_OLLAMA_NUM_CTX);
    expect(body.options.num_predict).toBe(1024);
    expect(body.options.temperature).toBe(0.7);
    expect(body.options).not.toHaveProperty('num_gpu');
  });

  it.each([0, 41])('pide %i capas en la GPU durante un turno', async (numGpu) => {
    const body = await sentBody({ numGpu });
    expect(body.options.num_gpu).toBe(numGpu);
  });

  it('las tres se pueden cambiar por configuración', async () => {
    const body = await sentBody({ keepAlive: '5m', numCtx: 8192, numPredict: 256 });

    expect(body.keep_alive).toBe('5m');
    expect(body.options.num_ctx).toBe(8192);
    expect(body.options.num_predict).toBe(256);
  });

  it('una respuesta cortada por la longitud entrega el texto que llegó, no el JSON a medias', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: {
          role: 'assistant',
          content: '{"text":"Había una vez una \\"historia\\" muy larga que no',
        },
        done: true,
        done_reason: 'length',
      }),
    );

    const result = await new OllamaLLM({ model: 'm' }, makeDeps()).generate({ text: 'cuenta' });

    expect(result.text).toBe('Había una vez una "historia" muy larga que no…');
    expect(result.emotion).toBe('neutral');
  });

  it('una respuesta cortada antes de llegar al texto no entrega el JSON crudo', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: '{"emotion":"happy","te' },
        done: true,
        done_reason: 'length',
      }),
    );

    await expect(
      new OllamaLLM({ model: 'm' }, makeDeps()).generate({ text: 'cuenta' }),
    ).rejects.toThrow(/cortada/);
  });
});

describe('OllamaLLM — opciones de Ollama (revisión de P-16)', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function reply(content: string, extra: Record<string, unknown> = {}): void {
    fetchSpy.mockResolvedValue(
      mockResponse({ message: { role: 'assistant', content }, done: true, ...extra }),
    );
  }

  function generate(config: Record<string, unknown> = {}) {
    return new OllamaLLM({ model: 'm', ...config }, makeDeps()).generate({ text: 'hola' });
  }

  it('keep_alive admite también un número, como Ollama (-1: no descargar nunca)', async () => {
    reply('{"text":"hi","emotion":"neutral"}');
    await generate({ keepAlive: -1 });

    const [, init] = fetchSpy.mock.calls[0]!;
    expect((JSON.parse(init?.body as string) as { keep_alive: unknown }).keep_alive).toBe(-1);
  });

  it('un keep_alive que Ollama no entendería se rechaza al arrancar, no en cada turno', () => {
    expect(() => new OllamaLLM({ model: 'm', keepAlive: '-1' }, makeDeps())).toThrow(
      OllamaLLMError,
    );
    expect(() => new OllamaLLM({ model: 'm', keepAlive: 'media hora' }, makeDeps())).toThrow(
      OllamaLLMError,
    );
  });

  it('una opción escrita como en el clasificador se rechaza diciendo cómo va aquí', () => {
    expect(() => new OllamaLLM({ model: 'm', num_ctx: 8192 }, makeDeps())).toThrow(/numCtx/);
    expect(() => new OllamaLLM({ model: 'm', num_gpu: 41 }, makeDeps())).toThrow(
      '`num_gpu` no es una opción de este módulo: aquí se escribe `numGpu`',
    );
  });

  it('si se cortó después del texto, el texto sale entero y sin puntos suspensivos', async () => {
    reply('{"text":"entero","emotion":"hap', { done_reason: 'length' });

    const result = await generate();

    expect(result.text).toBe('entero');
    expect(result.emotion).toBe('neutral');
  });

  it('si la emoción llegó entera antes del corte, se conserva', async () => {
    reply('{"emotion":"divertida","text":"qué bien que', { done_reason: 'length' });

    const result = await generate();

    expect(result.text).toBe('qué bien que…');
    expect(result.emotion).toBe('divertida');
  });

  it('un corte justo al terminar el JSON no cambia nada', async () => {
    reply('{"text":"hola","emotion":"divertida"}', { done_reason: 'length' });

    const result = await generate();

    expect(result).toMatchObject({ text: 'hola', emotion: 'divertida' });
  });

  it('sin texto que entregar, falla con un error del módulo', async () => {
    reply('{"emotion":"happy","te', { done_reason: 'length' });

    await expect(generate()).rejects.toBeInstanceOf(OllamaLLMError);
  });

  it('avisa cuando el prompt y el tope de respuesta no caben en el contexto', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    reply('{"text":"hi","emotion":"neutral"}', { prompt_eval_count: 3_500 });

    await generate({ numCtx: 4096, numPredict: 1024 });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/num_ctx/);
  });

  it('con sitio de sobra no avisa', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    reply('{"text":"hi","emotion":"neutral"}', { prompt_eval_count: 1_200 });

    await generate({ numCtx: 4096, numPredict: 1024 });

    expect(warn).not.toHaveBeenCalled();
  });
});

describe('OllamaLLM — arranque en frío', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Un fetch que no contesta y falla cuando le cortan, como el de verdad. */
  const hangUntilAborted: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
      });
    });

  function bodyOf(call: number): Record<string, unknown> {
    const init = fetchSpy.mock.calls[call]?.[1];
    return JSON.parse(init?.body as string) as Record<string, unknown>;
  }

  it('warmUp pide a Ollama que cargue el modelo, sin generar nada', async () => {
    fetchSpy.mockResolvedValue(mockResponse({ done: true, done_reason: 'load' }));
    const llm = new OllamaLLM({ model: 'qwen2.5:3b' }, makeDeps());

    await llm.warmUp();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('http://localhost:11434/api/chat');
    const body = bodyOf(0);
    // Los mismos keep_alive y contexto que un turno: con otros, Ollama recarga.
    expect(body).toMatchObject({
      model: 'qwen2.5:3b',
      messages: [],
      stream: false,
      keep_alive: DEFAULT_OLLAMA_KEEP_ALIVE,
      options: { num_ctx: DEFAULT_OLLAMA_NUM_CTX },
    });
    expect(body).not.toHaveProperty('format');
    expect(body.options).not.toHaveProperty('num_gpu');
  });

  it.each([0, 41])('warmUp pide %i capas en la GPU', async (numGpu) => {
    fetchSpy.mockResolvedValue(mockResponse({ done: true, done_reason: 'load' }));
    const llm = new OllamaLLM({ model: 'x', numGpu }, makeDeps());

    await llm.warmUp();

    expect(bodyOf(0)).toMatchObject({ options: { num_gpu: numGpu } });
  });

  it('warmUp no lanza si Ollama no está o le falta el modelo: lo dirá el turno', async () => {
    const llm = new OllamaLLM({ model: 'x' }, makeDeps());

    fetchSpy.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(llm.warmUp()).resolves.toBeUndefined();

    fetchSpy.mockResolvedValueOnce(
      mockResponse('model not found', { ok: false, status: 404, statusText: 'Not Found' }),
    );
    await expect(llm.warmUp()).resolves.toBeUndefined();
  });

  it('dos warmUp a la vez hacen una sola petición', async () => {
    let release: (response: Response) => void = () => undefined;
    fetchSpy.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const llm = new OllamaLLM({ model: 'x' }, makeDeps());

    const first = llm.warmUp();
    const second = llm.warmUp();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    release(mockResponse({ done: true }));
    await Promise.all([first, second]);

    // Terminada la carga, otra llamada vuelve a pedirla: Ollama pudo descargarlo.
    fetchSpy.mockResolvedValueOnce(mockResponse({ done: true }));
    await llm.warmUp();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('cargar puede tardar minutos: warmUp espera mucho más que un turno', () => {
    const cfg = OllamaLLMConfigSchema.parse({ model: 'x' });
    expect(cfg.warmUpTimeoutMs).toBeGreaterThanOrEqual(5 * cfg.timeoutMs);
  });

  it('si el turno agota su tiempo, el motivo es «timeout» y el modelo se queda cargando', async () => {
    fetchSpy.mockImplementationOnce(hangUntilAborted);
    fetchSpy.mockResolvedValueOnce(mockResponse({ done: true, done_reason: 'load' }));
    const llm = new OllamaLLM({ model: 'x', timeoutMs: 20 }, makeDeps());

    const err: unknown = await llm.generate({ text: 'hola' }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(OllamaLLMError);
    expect(classifyTurnFailure(err)).toBe('timeout');
    // Cortar la petición cancela la carga en Ollama. Se vuelve a pedir, ya sin
    // prisa, para que el siguiente mensaje encuentre el modelo listo.
    await vi.waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    expect(bodyOf(1)).toMatchObject({ messages: [] });
  });

  it('warmUp no puede esperar más que fetch: 5 minutos', () => {
    expect(() => OllamaLLMConfigSchema.parse({ model: 'x', warmUpTimeoutMs: 300_001 })).toThrow();
    expect(OllamaLLMConfigSchema.parse({ model: 'x', warmUpTimeoutMs: 300_000 })).toMatchObject({
      warmUpTimeoutMs: 300_000,
    });
  });

  it('warmUp deja de esperar a su tiempo, y no lanza', async () => {
    vi.useFakeTimers();
    try {
      fetchSpy.mockImplementationOnce(hangUntilAborted);
      const llm = new OllamaLLM({ model: 'x', warmUpTimeoutMs: 1_000 }, makeDeps());

      const warming = llm.warmUp();
      await vi.advanceTimersByTimeAsync(999);
      let done = false;
      void warming.then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await expect(warming).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('un corte que no es el del temporizador no deja el modelo cargando', async () => {
    // Si la petición se corta por otra cosa, no hay ninguna carga que retomar.
    const aborted = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    fetchSpy.mockRejectedValueOnce(aborted);
    const llm = new OllamaLLM({ model: 'x' }, makeDeps());

    await expect(llm.generate({ text: 'hola' })).rejects.toBeInstanceOf(OllamaLLMError);
    await new Promise((resolve) => setImmediate(resolve));

    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('si Ollama no está, el motivo es «unavailable» y no se insiste', async () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    fetchSpy.mockRejectedValue(new TypeError('fetch failed', { cause: refused }));
    const llm = new OllamaLLM({ model: 'x' }, makeDeps());

    const err: unknown = await llm.generate({ text: 'hola' }).catch((e: unknown) => e);

    expect(classifyTurnFailure(err)).toBe('unavailable');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('OllamaLLM — cortar la llamada (ADR 0036 §2)', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Un fetch que no contesta y falla cuando le cortan, como el de verdad. */
  const hangUntilAborted: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
      });
    });

  it('con la señal ya disparada no llega a llamar a Ollama', async () => {
    const llm = new OllamaLLM({ model: 'x' }, makeDeps());

    const err: unknown = await llm
      .generate({ text: 'hola', signal: AbortSignal.abort() })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(OllamaLLMError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('si la señal se dispara con la llamada en marcha, la corta, y no cuenta como tiempo agotado', async () => {
    fetchSpy.mockImplementationOnce(hangUntilAborted);
    fetchSpy.mockResolvedValue(mockResponse({ done: true, done_reason: 'load' }));
    const llm = new OllamaLLM({ model: 'x' }, makeDeps());
    const cancel = new AbortController();

    const call = llm.generate({ text: 'hola', signal: cancel.signal }).catch((e: unknown) => e);
    await vi.waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
    cancel.abort();
    const err: unknown = await call;

    expect(err).toBeInstanceOf(OllamaLLMError);
    expect((err as Error).message).toMatch(/cancelada/);
    expect(classifyTurnFailure(err)).toBe('unknown');
  });

  it('si vence el tope y luego llega la señal antes del rechazo, cuenta como tiempo agotado', async () => {
    vi.useFakeTimers();
    const cancel = new AbortController();
    fetchSpy.mockImplementationOnce(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            cancel.abort();
            reject(new DOMException('Petición abortada', 'AbortError'));
          });
        }),
    );
    fetchSpy.mockResolvedValue(mockResponse({ done: true }));
    const llm = new OllamaLLM({ model: 'x', timeoutMs: 5 }, makeDeps());

    const call = llm.generate({ text: 'hola', signal: cancel.signal }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(5);

    const err: unknown = await call;
    expect(err).toBeInstanceOf(OllamaLLMError);
    expect((err as Error).message).toMatch(/sin respuesta/);
    expect(classifyTurnFailure(err)).toBe('timeout');
  });

  it.each([
    { reader: 'json', cut: 'la señal', message: /cancelada/, reason: 'unknown' },
    { reader: 'json', cut: 'el tope', message: /sin respuesta/, reason: 'timeout' },
    { reader: 'text', cut: 'la señal', message: /cancelada/, reason: 'unknown' },
    { reader: 'text', cut: 'el tope', message: /sin respuesta/, reason: 'timeout' },
  ] as const)(
    '$cut interrumpe la lectura del cuerpo con $reader',
    async ({ reader, cut, message, reason }) => {
      vi.useFakeTimers();
      const cancel = new AbortController();
      const response = mockResponse(null, {
        ok: reader === 'json',
        status: reader === 'json' ? 200 : 503,
      });
      const read = vi.spyOn(response, reader);
      const aborted = vi.fn();
      fetchSpy.mockImplementationOnce((_input, init) => {
        read.mockImplementation(
          () =>
            new Promise<never>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                aborted();
                reject(new DOMException('Lectura abortada', 'AbortError'));
              });
            }),
        );
        return Promise.resolve(response);
      });
      fetchSpy.mockResolvedValue(mockResponse({ done: true }));
      const llm = new OllamaLLM({ model: 'x', timeoutMs: 5 }, makeDeps());
      const call = llm.generate({ text: 'hola', signal: cancel.signal }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(0);
      expect(read).toHaveBeenCalledTimes(1);

      if (cut === 'la señal') cancel.abort();
      else await vi.advanceTimersByTimeAsync(5);

      expect(aborted).toHaveBeenCalledTimes(1);
      const err: unknown = await call;
      expect(err).toBeInstanceOf(OllamaLLMError);
      expect((err as Error).message).toMatch(message);
      expect(classifyTurnFailure(err)).toBe(reason);
    },
  );

  it('cortarla también cancela la carga del modelo, así que se vuelve a pedir', async () => {
    fetchSpy.mockImplementationOnce(hangUntilAborted);
    fetchSpy.mockResolvedValue(mockResponse({ done: true, done_reason: 'load' }));
    const llm = new OllamaLLM({ model: 'x' }, makeDeps());
    const cancel = new AbortController();

    const call = llm.generate({ text: 'hola', signal: cancel.signal }).catch((e: unknown) => e);
    await vi.waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });
    cancel.abort();
    await call;

    await vi.waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    const init = fetchSpy.mock.calls[1]?.[1];
    expect(JSON.parse(init?.body as string)).toMatchObject({ messages: [] });
  });

  it('una llamada que contesta deja de escuchar la señal', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: {
          role: 'assistant',
          content: JSON.stringify({ text: 'hola', emotion: 'neutral' }),
        },
        done: true,
      }),
    );
    const llm = new OllamaLLM({ model: 'x' }, makeDeps());
    const cancel = new AbortController();
    const add = vi.spyOn(cancel.signal, 'addEventListener');
    const remove = vi.spyOn(cancel.signal, 'removeEventListener');

    await llm.generate({ text: 'hola', signal: cancel.signal });

    expect(add).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]?.[1]);
  });
});
