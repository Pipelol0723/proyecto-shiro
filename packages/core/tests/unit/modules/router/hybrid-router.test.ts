import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../../../src/core/event-bus.js';
import { Logger } from '../../../../src/core/logger.js';
import {
  CLASSIFIER_ABANDON_MS,
  HybridRouter,
  HybridRouterConfigSchema,
  HybridRouterError,
  routeByHeuristic,
  requiresToolsByHeuristic,
} from '../../../../src/modules/router/hybrid-router.js';
import { OllamaLLMConfigSchema } from '../../../../src/modules/llm/ollama-llm.js';
import {
  DEFAULT_OLLAMA_KEEP_ALIVE,
  DEFAULT_OLLAMA_NUM_CTX,
} from '../../../../src/modules/llm/ollama-options.js';
import type { ModuleDeps } from '../../../../src/core/module-loader.js';

function makeDeps(): ModuleDeps {
  const logger = new Logger('error', { module: 'test' });
  return { logger, bus: new EventBus({ logger }) };
}

function mockResponse(body: unknown, init: { ok?: boolean; status?: number } = {}): Response {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: () => Promise.resolve(body),
  } as Response;
}

/** Construye un response Ollama que envuelve un JSON string en `message.content`. */
function classifierResponse(tier: 'local' | 'cloud', requiresTools = false): Response {
  return mockResponse({
    message: {
      role: 'assistant',
      content: JSON.stringify({ tier, requires_tools: requiresTools }),
    },
  });
}

describe('HybridRouterConfigSchema', () => {
  it('rellena defaults razonables', () => {
    const cfg = HybridRouterConfigSchema.parse({});
    expect(cfg.classifier_model).toBe('qwen2.5:3b');
    expect(cfg.classifier_host).toBe('http://localhost:11434');
    expect(cfg.timeout_ms).toBe(2_000);
  });

  it('acepta cloud_threshold (aunque V1 lo ignore)', () => {
    const cfg = HybridRouterConfigSchema.parse({ cloud_threshold: 0.6 });
    expect(cfg.cloud_threshold).toBe(0.6);
  });

  it('rechaza host que no es URL', () => {
    expect(() => HybridRouterConfigSchema.parse({ classifier_host: 'no-url' })).toThrow();
  });

  it('rechaza timeout_ms no positivo', () => {
    expect(() => HybridRouterConfigSchema.parse({ timeout_ms: 0 })).toThrow();
    expect(() => HybridRouterConfigSchema.parse({ timeout_ms: -100 })).toThrow();
  });

  it.each([-1, 1.5, 1000, null])('rechaza num_gpu con valor %s', (num_gpu) => {
    expect(() => HybridRouterConfigSchema.parse({ num_gpu })).toThrow();
  });
});

describe('routeByHeuristic', () => {
  it('texto corto sin keywords complejos → local', () => {
    expect(routeByHeuristic('hola')).toBe('local');
    expect(routeByHeuristic('qué hora es')).toBe('local');
    expect(routeByHeuristic('gracias')).toBe('local');
  });

  it('texto > 200 caracteres → cloud', () => {
    const longText = 'a'.repeat(201);
    expect(routeByHeuristic(longText)).toBe('cloud');
  });

  it('detecta verbos complejos en español', () => {
    expect(routeByHeuristic('explícame los modelos de difusión')).toBe('cloud');
    expect(routeByHeuristic('analiza este código por favor')).toBe('cloud');
    expect(routeByHeuristic('compara React vs Vue')).toBe('cloud');
    expect(routeByHeuristic('diseña una arquitectura para X')).toBe('cloud');
  });

  it('detecta verbos complejos en inglés', () => {
    expect(routeByHeuristic('explain quantum entanglement')).toBe('cloud');
    expect(routeByHeuristic('debug this stack trace')).toBe('cloud');
  });

  it('case-insensitive', () => {
    expect(routeByHeuristic('EXPLICA esto')).toBe('cloud');
    expect(routeByHeuristic('Compara A y B')).toBe('cloud');
  });

  it('fuerza cloud cuando la query pide una acción sobre el sistema (ADR 0022 §5)', () => {
    expect(routeByHeuristic('lee el archivo README')).toBe('cloud');
    expect(routeByHeuristic('ejecuta git status')).toBe('cloud');
    expect(routeByHeuristic('muestra el contenido de notas.txt')).toBe('cloud');
  });
});

describe('requiresToolsByHeuristic', () => {
  it.each([
    'recuérdame sacar la pizza en diez minutos',
    'Recuerdame llamar a mamá',
    'acuérdame de llamar a mamá',
    '¿puedes recordármelo mañana?',
    'pon un temporizador de 5 minutos',
    'avísame a las seis',
    '¿puedes avisarme cuando sean las 6?',
    '¿qué recordatorios tengo?',
    'ponme una alarma',
    'despiértame a las 7',
  ])('detecta un recordatorio o temporizador en «%s» y fuerza cloud', (text) => {
    expect(requiresToolsByHeuristic(text)).toBe(true);
    expect(routeByHeuristic(text)).toBe('cloud');
  });

  it.each(['¿recuerdas lo de ayer?', 'recuerdo que llovía', 'me acuerdo de ti'])(
    'mantiene en local la charla «%s»',
    (text) => {
      expect(requiresToolsByHeuristic(text)).toBe(false);
      expect(routeByHeuristic(text)).toBe('local');
    },
  );

  it('detecta vocabulario de archivos, rutas y comandos', () => {
    expect(requiresToolsByHeuristic('lee el archivo config')).toBe(true);
    expect(requiresToolsByHeuristic('lista la carpeta de descargas')).toBe(true);
    expect(requiresToolsByHeuristic('ejecuta el comando de build')).toBe(true);
    expect(requiresToolsByHeuristic('haz git commit')).toBe(true);
    expect(requiresToolsByHeuristic('abre notas.md')).toBe(true);
    expect(requiresToolsByHeuristic('cuál es la ruta del proyecto')).toBe(true);
  });

  it('no dispara con charla casual ni razonamiento sin acción', () => {
    expect(requiresToolsByHeuristic('hola, cómo estás')).toBe(false);
    expect(requiresToolsByHeuristic('explícame los modelos de difusión')).toBe(false);
    expect(requiresToolsByHeuristic('qué hora es')).toBe(false);
  });

  it('detecta los gatillos de self-dev (ADR 0023) → fuerza cloud', () => {
    expect(requiresToolsByHeuristic('usá tu self-dev para proponer un PR')).toBe(true);
    expect(requiresToolsByHeuristic('Shiro, arrancá una sesión de selfdev')).toBe(true);
    expect(requiresToolsByHeuristic('abrí un pull request con esa mejora')).toBe(true);
    expect(requiresToolsByHeuristic('proponé un PR que agregue un comentario a slugTopic')).toBe(
      true,
    );
    expect(routeByHeuristic('usá tu self-dev para proponer un PR')).toBe('cloud');
  });
});

describe('HybridRouter', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('id es "router:hybrid"', () => {
    const router = new HybridRouter({}, makeDeps());
    expect(router.id).toBe('router:hybrid');
  });

  it('constructor lanza con config inválida', () => {
    expect(() => new HybridRouter({ classifier_host: 'no-url' }, makeDeps())).toThrow(
      HybridRouterError,
    );
  });

  it('route llama al endpoint correcto del clasificador', async () => {
    fetchSpy.mockResolvedValue(classifierResponse('local'));

    const router = new HybridRouter(
      { classifier_host: 'http://x:1234', classifier_model: 'qwen2.5:3b' },
      makeDeps(),
    );
    await router.route({ text: 'hola' });

    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('http://x:1234/api/chat');
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(body.model).toBe('qwen2.5:3b');
    expect(body.format).toMatchObject({
      type: 'object',
      required: ['tier', 'requires_tools'],
    });
    const options = body.options as Record<string, unknown>;
    expect(options.temperature).toBe(0);
  });

  it('route devuelve "local" cuando el clasificador dice local', async () => {
    fetchSpy.mockResolvedValue(classifierResponse('local'));

    const router = new HybridRouter({}, makeDeps());
    const tier = await router.route({ text: 'hola' });
    expect(tier).toBe('local');
  });

  it('route devuelve "cloud" cuando el clasificador dice cloud', async () => {
    fetchSpy.mockResolvedValue(classifierResponse('cloud'));

    const router = new HybridRouter({}, makeDeps());
    const tier = await router.route({ text: 'explica los modelos de difusión' });
    expect(tier).toBe('cloud');
  });

  it('fast-path: query con tool-markers va a cloud SIN consultar al clasificador', async () => {
    fetchSpy.mockResolvedValue(classifierResponse('local'));

    const router = new HybridRouter({}, makeDeps());
    const tier = await router.route({ text: 'lee el archivo README' });

    expect(tier).toBe('cloud');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fuerza cloud cuando el clasificador marca requires_tools (aunque tier sea local)', async () => {
    fetchSpy.mockResolvedValue(classifierResponse('local', true));

    const router = new HybridRouter({}, makeDeps());
    // Texto sin tool-markers explícitos → llega al clasificador, que lo marca.
    const tier = await router.route({ text: 'necesito que prepares mi entorno' });

    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(tier).toBe('cloud');
  });

  it('respeta el tier del clasificador cuando requires_tools es false', async () => {
    fetchSpy.mockResolvedValue(classifierResponse('local', false));

    const router = new HybridRouter({}, makeDeps());
    expect(await router.route({ text: 'cuéntame un chiste' })).toBe('local');
  });

  it('tolera un clasificador que omite requires_tools (default false)', async () => {
    // Shape "viejo" sin el campo requires_tools.
    fetchSpy.mockResolvedValue(
      mockResponse({ message: { role: 'assistant', content: JSON.stringify({ tier: 'local' }) } }),
    );

    const router = new HybridRouter({}, makeDeps());
    expect(await router.route({ text: 'cuéntame un chiste' })).toBe('local');
  });

  it('route cae a heurística cuando fetch rechaza', async () => {
    fetchSpy.mockRejectedValue(new Error('ECONNREFUSED'));

    const router = new HybridRouter({}, makeDeps());
    // Texto corto sin complejidad → heurística devuelve local.
    expect(await router.route({ text: 'hola' })).toBe('local');
    // Texto largo → heurística devuelve cloud.
    expect(await router.route({ text: 'x'.repeat(250) })).toBe('cloud');
  });

  it('route cae a heurística cuando el clasificador devuelve 5xx', async () => {
    fetchSpy.mockResolvedValue(mockResponse({ error: 'down' }, { ok: false, status: 503 }));

    const router = new HybridRouter({}, makeDeps());
    expect(await router.route({ text: 'analiza esto' })).toBe('cloud'); // por heurística
  });

  it('route cae a heurística cuando el response no tiene la forma esperada', async () => {
    fetchSpy.mockResolvedValue(mockResponse({ totally: 'wrong' }));

    const router = new HybridRouter({}, makeDeps());
    expect(await router.route({ text: 'hola' })).toBe('local');
  });

  it('route cae a heurística cuando el content no es JSON parseable', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({ message: { role: 'assistant', content: 'esto no es JSON' } }),
    );

    const router = new HybridRouter({}, makeDeps());
    expect(await router.route({ text: 'hola' })).toBe('local');
  });

  it('route cae a heurística cuando el tier no está en el enum', async () => {
    fetchSpy.mockResolvedValue(
      mockResponse({
        message: { role: 'assistant', content: JSON.stringify({ tier: 'edge' }) },
      }),
    );

    const router = new HybridRouter({}, makeDeps());
    // Heurística sobre 'hola' → 'local'.
    expect(await router.route({ text: 'hola' })).toBe('local');
  });
});

// P-16, R-141 y R-142: el clasificador comparte modelo con la respuesta. Con
// otro tamaño de contexto, Ollama recarga el modelo en cada cambio.
describe('HybridRouter — opciones de Ollama (P-16)', () => {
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
    fetchSpy.mockResolvedValue(classifierResponse('local'));
    await new HybridRouter(config, makeDeps()).route({ text: 'hola' });
    const [, init] = fetchSpy.mock.calls[0]!;
    return JSON.parse(init?.body as string) as SentBody;
  }

  it('pide la clasificación sin razonamiento previo', async () => {
    // Un modelo que razona gasta en pensar los 48 tokens y no llega a tiempo.
    expect((await sentBody({})).think).toBe(false);
  });

  it('mantiene el modelo cargado, usa el contexto de la respuesta y pide una salida corta', async () => {
    const body = await sentBody({});

    expect(body.keep_alive).toBe(DEFAULT_OLLAMA_KEEP_ALIVE);
    expect(body.options.num_ctx).toBe(DEFAULT_OLLAMA_NUM_CTX);
    expect(body.options.num_predict).toBe(48);
    expect(body.options.temperature).toBe(0);
    expect(body.options).not.toHaveProperty('num_gpu');
  });

  it.each([0, 41])('pide %i capas en la GPU durante la clasificación', async (num_gpu) => {
    const body = await sentBody({ num_gpu });
    expect(body.options.num_gpu).toBe(num_gpu);
  });

  it('las tres se pueden cambiar por configuración', async () => {
    const body = await sentBody({ keep_alive: '5m', num_ctx: 8192, num_predict: 32 });

    expect(body.keep_alive).toBe('5m');
    expect(body.options.num_ctx).toBe(8192);
    expect(body.options.num_predict).toBe(32);
  });

  it('por defecto, el clasificador y la respuesta piden el mismo contexto', () => {
    const router = HybridRouterConfigSchema.parse({});
    const llm = OllamaLLMConfigSchema.parse({ model: 'm' });

    expect(router.num_ctx).toBe(llm.numCtx);
    expect(router.keep_alive).toBe(llm.keepAlive);
  });
});

describe('HybridRouter — opciones de Ollama (revisión de P-16)', () => {
  it('keep_alive admite un número y rechaza lo que Ollama no entendería', () => {
    expect(HybridRouterConfigSchema.parse({ keep_alive: -1 }).keep_alive).toBe(-1);
    expect(() => new HybridRouter({ keep_alive: '-1' }, makeDeps())).toThrow(HybridRouterError);
  });

  it('una opción escrita como en el LLM se rechaza diciendo cómo va aquí', () => {
    expect(() => new HybridRouter({ numCtx: 8192 }, makeDeps())).toThrow(/num_ctx/);
    expect(() => new HybridRouter({ numGpu: 41 }, makeDeps())).toThrow(
      '`numGpu` no es una opción de este módulo: aquí se escribe `num_gpu`',
    );
  });
});

describe('HybridRouter — clasificador lento', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
  let signal: AbortSignal | undefined;
  let answer: (response: Response) => void;
  let fail: (reason: unknown) => void;

  /** Un fetch que contesta cuando el test quiere y falla si le cortan, como el de verdad. */
  const controlledFetch: typeof fetch = (_input, init) =>
    new Promise<Response>((resolve, reject) => {
      signal = init?.signal ?? undefined;
      answer = resolve;
      fail = reject;
      signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
      });
    });

  beforeEach(() => {
    signal = undefined;
    answer = () => undefined;
    fail = () => undefined;
    fetchSpy = vi.fn<typeof fetch>(controlledFetch);
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('si tarda, decide la heurística sin cortar la petición', async () => {
    const router = new HybridRouter({ timeout_ms: 20 }, makeDeps());

    expect(await router.route({ text: 'x'.repeat(250) })).toBe('cloud');

    // Cortarla cancelaría la carga del modelo en Ollama, y la respuesta del
    // turno la empezaría de cero.
    expect(signal?.aborted).toBe(false);

    // La respuesta que llega tarde se descarta sin más.
    answer(classifierResponse('local'));
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('una petición abandonada que acaba fallando no deja un rechazo sin atender', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const router = new HybridRouter({ timeout_ms: 20 }, makeDeps());
      expect(await router.route({ text: 'hola' })).toBe('local');
      expect(signal?.aborted).toBe(false);

      fail(new Error('Ollama se cayó después'));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('mientras la petición abandonada no acaba, no lanza otra: decide la heurística', async () => {
    const router = new HybridRouter({ timeout_ms: 20 }, makeDeps());
    expect(await router.route({ text: 'hola' })).toBe('local');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Otro mensaje con la primera petición aún viva: haría cola detrás de
    // ella en Ollama. No se lanza.
    expect(await router.route({ text: 'x'.repeat(250) })).toBe('cloud');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Cuando la primera acaba, el clasificador vuelve a usarse.
    answer(classifierResponse('local'));
    await new Promise((resolve) => setImmediate(resolve));
    fetchSpy.mockResolvedValueOnce(classifierResponse('cloud'));
    expect(await router.route({ text: 'hola' })).toBe('cloud');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('una petición abandonada que falla también deja el paso libre', async () => {
    const router = new HybridRouter({ timeout_ms: 20 }, makeDeps());
    expect(await router.route({ text: 'hola' })).toBe('local');

    fail(new Error('Ollama se cayó después'));
    await new Promise((resolve) => setImmediate(resolve));
    fetchSpy.mockResolvedValueOnce(classifierResponse('cloud'));
    expect(await router.route({ text: 'hola' })).toBe('cloud');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('una petición que no acaba nunca se corta al cabo de un rato', async () => {
    vi.useFakeTimers();
    const router = new HybridRouter({ timeout_ms: 20 }, makeDeps());

    const routed = router.route({ text: 'hola' });
    await vi.advanceTimersByTimeAsync(20);
    expect(await routed).toBe('local');
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(CLASSIFIER_ABANDON_MS);
    expect(signal?.aborted).toBe(true);
  });

  it('si contesta a tiempo, no queda ningún temporizador pendiente', async () => {
    vi.useFakeTimers();
    fetchSpy.mockResolvedValueOnce(classifierResponse('cloud'));
    const router = new HybridRouter({}, makeDeps());

    expect(await router.route({ text: 'hola' })).toBe('cloud');
    expect(vi.getTimerCount()).toBe(0);
  });
});
