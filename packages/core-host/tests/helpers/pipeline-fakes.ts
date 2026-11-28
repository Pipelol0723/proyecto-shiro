/**
 * Dobles de prueba compartidos del pipeline (P-30).
 *
 * Los mocks que tenía cada test no llevaban `generateWithTools` ni un
 * registro con herramientas, así que la rama que cablea los permisos
 * (ADR 0022 §4 y §5) no la ejecutaba ningún test (R-188). Estos sí la
 * recorren: el modelo falso pide herramientas a través del `executeTool`
 * que le da el pipeline, igual que el bucle real.
 */

import { z } from 'zod';
import { EventBus, Logger, ToolsRegistry } from '@proyecto-shiro/core';
import type {
  IAvatarModule,
  ILLMModule,
  IMemoryModule,
  IRouterModule,
  ISTTModule,
  IToolModule,
  ITTSModule,
  LLMRequest,
  LLMResponse,
  LLMTier,
  LLMToolDefinition,
  LoadedModules,
  MemoryEntry,
} from '@proyecto-shiro/core';

export function makeLogger(): Logger {
  return new Logger('error', { module: 'test' });
}

/** Promesa que se resuelve a mano: deja un turno «en vuelo» sin esperas reales. */
export interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Una herramienta que el modelo falso pide durante `generateWithTools`. */
export interface FakeToolCall {
  name: string;
  args: unknown;
}

export interface FakeLLMOptions {
  /** Lo que contesta; por defecto, `<id> responde`. Puede depender de la petición. */
  response?: LLMResponse | ((request: LLMRequest) => LLMResponse);
  /**
   * Con valor (aunque sea vacío), el modelo sabe usar herramientas:
   * `generateWithTools` existe y pide estas, en orden. Sin valor, el método no
   * existe, como en un modelo local.
   */
  toolScript?: readonly FakeToolCall[];
  /** `generateWithTools` rechaza con este error antes de pedir nada. */
  toolsError?: Error;
  /** `generateWithTools` rechaza con este error después de las herramientas. */
  failAfterTools?: Error;
  /** Cada llamada espera a esto antes de contestar. */
  hold?: (request: LLMRequest) => Promise<void>;
}

export interface FakeLLM extends ILLMModule {
  /** Peticiones que llegaron a `generate`. */
  readonly requests: LLMRequest[];
  /** Peticiones que llegaron a `generateWithTools`, con lo que se le ofreció. */
  readonly toolRequests: { request: LLMRequest; tools: LLMToolDefinition[] }[];
  /** Lo que el pipeline devolvió al modelo por cada herramienta que pidió. */
  readonly toolOutcomes: { name: string; ok: boolean; output: string }[];
}

export function makeFakeLLM(id: string, opts: FakeLLMOptions = {}): FakeLLM {
  const requests: LLMRequest[] = [];
  const toolRequests: FakeLLM['toolRequests'] = [];
  const toolOutcomes: FakeLLM['toolOutcomes'] = [];
  const respond = (request: LLMRequest): LLMResponse => {
    if (typeof opts.response === 'function') return opts.response(request);
    return opts.response ?? { text: `${id} responde`, emotion: 'neutral', tokensUsed: 5 };
  };
  const llm: FakeLLM = {
    id,
    requests,
    toolRequests,
    toolOutcomes,
    generate: async (request) => {
      requests.push(request);
      await opts.hold?.(request);
      return respond(request);
    },
  };
  const script = opts.toolScript;
  if (script !== undefined) {
    llm.generateWithTools = async (request, options) => {
      toolRequests.push({ request, tools: options.tools });
      await opts.hold?.(request);
      if (opts.toolsError !== undefined) throw opts.toolsError;
      for (const call of script) {
        const outcome = await options.executeTool(call.name, call.args);
        toolOutcomes.push({ name: call.name, ...outcome });
      }
      if (opts.failAfterTools !== undefined) throw opts.failAfterTools;
      return respond(request);
    };
  }
  return llm;
}

export function makeFakeRouter(tier: LLMTier = 'local'): IRouterModule {
  return { id: 'router:fake', route: () => Promise.resolve(tier) };
}

export interface FakeMemory extends IMemoryModule {
  readonly saved: MemoryEntry[];
}

/**
 * Memoria en un array. `getRecent` devuelve lo guardado hasta ese momento,
 * sin la entrada excluida: sirve para ver qué contexto tenía un turno.
 */
export function makeFakeMemory(): FakeMemory {
  const saved: MemoryEntry[] = [];
  return {
    id: 'memory:fake',
    saved,
    save: (entry) => {
      saved.push(entry);
      return Promise.resolve();
    },
    getRecent: (userId, limit, options) =>
      Promise.resolve(
        saved
          .filter((entry) => entry.userId === userId && entry.id !== options?.excludeId)
          .slice(-limit),
      ),
    clear: () => Promise.resolve(),
  };
}

export function makeModules(overrides: Partial<LoadedModules> = {}): LoadedModules {
  return {
    llmLocal: makeFakeLLM('llm:local-fake'),
    llmCloud: makeFakeLLM('llm:cloud-fake'),
    router: makeFakeRouter(),
    stt: { id: 'stt:noop' } as ISTTModule,
    tts: { id: 'tts:noop' } as ITTSModule,
    memory: makeFakeMemory(),
    avatar: { id: 'avatar:noop' } as IAvatarModule,
    tools: registryWith([]),
    ...overrides,
  };
}

/** Herramienta de prueba: por defecto, `fs:read` automática que devuelve «contenido». */
export function fakeTool(over: Partial<IToolModule> = {}): IToolModule {
  return {
    id: 'fs:read',
    name: 'fs_read',
    description: 'Lee un archivo',
    schema: z.object({ path: z.string() }),
    permissionTier: 'auto',
    execute: () => Promise.resolve({ ok: true, output: 'contenido' }),
    ...over,
  };
}

/** El registro real de herramientas, con las que se le pasen. */
export function registryWith(tools: readonly IToolModule[]): ToolsRegistry {
  const logger = makeLogger();
  const registry = new ToolsRegistry({}, { logger, bus: new EventBus({ logger }) });
  for (const tool of tools) registry.register(tool);
  return registry;
}
