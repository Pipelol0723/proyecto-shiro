/**
 * Integration test del bootstrap completo del core-host.
 *
 * Valida que el cliente WebSocketTransport se conecta, emite
 * `user:message`, y recibe la cadena de eventos que el simulador del
 * server genera (`router:routed` → `llm:responded` → `tts:audio-ended`).
 *
 * Es el primer test "end-to-end real" del split cliente/server.
 *
 * Los tests que mandan un turno sustituyen los modelos y el router por
 * dobles (`withFakes`). Antes usaban Ollama de verdad: sin él en marcha, el
 * turno acababa en la frase de error y el test pasaba igual (R-190).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  CharacterSchema,
  EventBus,
  Logger,
  ModulesConfigSchema,
  WebSocketTransport,
  localDay,
  type Character,
  type EventMap,
  type ILLMModule,
  type LLMRequest,
  type LLMResponse,
  type LLMTier,
  type ModuleLoader,
  type WebSocketCtor,
} from '@proyecto-shiro/core';
import { WebSocket } from 'ws';
import { parse as parseYaml } from 'yaml';
import {
  MemoryManager,
  NotesConfigError,
  NoticesConfigError,
  SystemTTS,
} from '@proyecto-shiro/core/node';
import { bootstrap, type BootstrapResult } from '../../src/bootstrap.js';
import { WebSocketServerTransport } from '../../src/transports/websocket-server-transport.js';
import { REVIEW_SYSTEM_PROMPT } from '../../src/notes/review-prompt.js';
import { makeFakeLLM, makeFakeRouter, type FakeLLM } from '../helpers/pipeline-fakes.js';

const FIXTURE_YAML = `
version: 1
modules:
  llm:
    local:
      active: OllamaLLM
      config: { model: 'mock' }
    cloud:
      active: AnthropicLLM
      config: { model: 'mock-cloud' }
  router:
    active: HybridRouter
    config: {}
  stt:
    active: WhisperSTT
    config: { language: 'es' }
  tts:
    active: ElevenLabsTTS
    config: { voice_id: 'mock' }
  memory:
    active: MemoryManager
    config:
      user_id: 'default'
      letta:
        base_url: 'http://localhost:8283'
        agent_id: 'test-agent'
        timeout_ms: 100
      local:
        db_path: ':memory:'
      drainer:
        interval_ms: 60000
        batch_size: 10
      public:
        agent_id: 'test-agent-public'
  avatar:
    active: Live2DAvatar
    config: {}
character:
  file: 'src/character/characters/default.yaml'
`;

const FIXTURE_CHARACTER: Character = CharacterSchema.parse({
  version: 1,
  identity: {
    name: 'Shiro',
    pronouns: 'ella',
  },
  personality: {
    traits: ['curiosa', 'directa'],
    speech_style: 'natural',
  },
});

function loadFixtureConfig() {
  return ModulesConfigSchema.parse(parseYaml(FIXTURE_YAML));
}

function makeLogger(): Logger {
  return new Logger('error', { module: 'integration' });
}

/** Sustituye los dos modelos y el router por dobles: el turno no sale de aquí. */
function withFakes(
  fakes: { local?: ILLMModule; cloud?: ILLMModule; tier?: LLMTier } = {},
): (loader: ModuleLoader) => void {
  return (loader) => {
    loader.register('OllamaLLM', () => fakes.local ?? makeFakeLLM('llm:local-fake'));
    loader.register('AnthropicLLM', () => fakes.cloud ?? makeFakeLLM('llm:cloud-fake'));
    loader.register('HybridRouter', () => makeFakeRouter(fakes.tier ?? 'local'));
  };
}

async function waitFor(
  predicate: () => boolean,
  { timeoutMs = 3000, intervalMs = 10 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor: timeout tras ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** Carpetas temporales de los tests que usan una memoria en disco. */
const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

describe('core-host bootstrap end-to-end', () => {
  let result: BootstrapResult | null = null;

  afterEach(async () => {
    if (result) {
      await result.shutdown();
      result = null;
    }
  });

  it('rechaza un nivel de iniciativa inválido antes de abrir el transporte', async () => {
    const config = ModulesConfigSchema.parse({
      ...loadFixtureConfig(),
      initiative: { level: 'max' },
    });
    await expect(
      bootstrap({
        // Abrir el transporte fallaría con este puerto: el error de config debe llegar primero.
        port: -1,
        config,
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
      }),
    ).rejects.toThrow(/^config initiative inválida — level:/);
  });

  it('arranca con el repaso de apuntes desactivado', async () => {
    result = await bootstrap({
      port: 0,
      config: ModulesConfigSchema.parse({ ...loadFixtureConfig(), notes: { reviewer: 'none' } }),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      registerModules: withFakes(),
    });

    expect(result.transport.port).toBeGreaterThan(0);
    expect(result.review).toBeUndefined();
  });

  it.each(['cloud', 'local'] as const)(
    'con el repaso en %s: tras un turno y una pausa, apunta y anuncia la lista',
    async (reviewer) => {
      const answer = JSON.stringify({
        changes: [
          { op: 'open', kind: 'topic', text: 'Iba a probar la voz nueva.', sources: ['m1'] },
        ],
      });
      const respond = (request: LLMRequest): LLMResponse => ({
        text: request.systemPrompt === REVIEW_SYSTEM_PROMPT ? answer : 'Vale.',
        emotion: 'neutral',
      });
      const cloud = makeFakeLLM('llm:cloud-fake', { response: respond });
      const local = makeFakeLLM('llm:local-fake', { response: respond });
      const reviews = (llm: FakeLLM): LLMRequest[] =>
        llm.requests.filter((request) => request.systemPrompt === REVIEW_SYSTEM_PROMPT);
      result = await bootstrap({
        port: 0,
        config: ModulesConfigSchema.parse({
          ...loadFixtureConfig(),
          // Una pausa de 60 ms, para no esperar los diez minutos.
          notes: { reviewer, review_after_minutes: 0.001 },
        }),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes({ cloud, local }),
      });
      const { review, transport } = result;
      expect(review).toBeDefined();
      const client = new WebSocketTransport({
        url: `ws://127.0.0.1:${transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
      const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
      const reported: EventMap['notes:reported'][] = [];
      let ended = 0;
      clientBus.on('notes:reported', (p) => {
        reported.push(p);
      });
      clientBus.on('turn:ended', () => {
        ended += 1;
      });

      try {
        await waitFor(() => client.getState() === 'open');
        // El tic se da a mano, sin esperar a la vuelta de cinco segundos. La
        // primera pasada solo deja la marca: no repasa hacia atrás.
        review?.tick();
        await new Promise((resolve) => setTimeout(resolve, 30));
        await clientBus.emit('user:message', { text: 'Mañana pruebo la voz nueva', userId: 'me' });
        await waitFor(() => ended === 1);
        expect(reviews(cloud)).toHaveLength(0);
        expect(reviews(local)).toHaveLength(0);

        await new Promise((resolve) => setTimeout(resolve, 120));
        review?.tick();
        await waitFor(() => reported.some(({ notes }) => notes.length === 1));

        expect(reported.at(-1)?.notes[0]).toMatchObject({
          kind: 'topic',
          state: 'open',
          text: 'Iba a probar la voz nueva.',
        });
        expect(reviews(reviewer === 'cloud' ? cloud : local)).toHaveLength(1);
        expect(reviews(reviewer === 'cloud' ? local : cloud)).toHaveLength(0);
      } finally {
        await client.close();
      }
    },
  );

  it('rechaza un modelo de repaso inválido antes de abrir el transporte', async () => {
    await expect(
      bootstrap({
        port: -1,
        config: ModulesConfigSchema.parse({ ...loadFixtureConfig(), notes: { reviewer: 'nadie' } }),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
      }),
    ).rejects.toThrow(NotesConfigError);
  });

  it('escucha en 127.0.0.1 por defecto', async () => {
    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
    });
    expect(result.transport.address).toBe('127.0.0.1');
  });

  it('reinicia la presencia al conectar otro cliente por WebSocket', async () => {
    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
    });
    const { presence, transport } = result;
    const connect = () =>
      new WebSocketTransport({
        url: `ws://127.0.0.1:${transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
    const first = connect();
    const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [first] });

    try {
      await waitFor(() => first.getState() === 'open');
      await clientBus.emit('presence:reported', {
        visible: true,
        muted: true,
        composing: true,
        userId: 'me',
      });
      await waitFor(() => presence.get().inFront);

      const second = connect();
      try {
        await waitFor(() => second.getState() === 'open');
        expect(presence.get()).toEqual({
          connected: true,
          inFront: false,
          muted: false,
          composing: false,
        });
      } finally {
        await second.close();
      }
    } finally {
      await first.close();
    }
  });

  // ADR 0036 §9: la app enseña siempre lo gastado y el tope.
  it('al conectar un cliente le llega usage:reported con el tope de la configuración', async () => {
    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
    });
    const client = new WebSocketTransport({
      url: `ws://127.0.0.1:${result.transport.port}/bus`,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
    const reports: EventMap['usage:reported'][] = [];
    clientBus.on('usage:reported', (report) => {
      reports.push(report);
    });

    try {
      await waitFor(() => reports.length > 0);
      expect(reports[0]).toMatchObject({
        usd: { user: 0, shiro: 0, system: 0 },
        capUsd: 10,
        capReached: false,
        complete: true,
      });
    } finally {
      await client.close();
    }
  });

  it('anuncia la iniciativa y los apuntes al conectar y publica los cambios de iniciativa', async () => {
    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
    });
    const client = new WebSocketTransport({
      url: `ws://127.0.0.1:${result.transport.port}/bus`,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
    const changes: EventMap['initiative:changed'][] = [];
    clientBus.on('initiative:changed', (change) => {
      changes.push(change);
    });
    const reports: EventMap['notes:reported'][] = [];
    clientBus.on('notes:reported', (report) => {
      reports.push(report);
    });

    try {
      await waitFor(() => changes.length > 0 && reports.length > 0);
      expect(reports[0]).toEqual({ notes: [], userId: 'default' });
      expect(changes[0]).toMatchObject({ level: 'off', capReached: false });
      await clientBus.emit('initiative:set', { level: 'normal', userId: 'me' });
      await waitFor(() => changes.length > 1);
      expect(changes[1]).toMatchObject({ level: 'normal', capReached: false });
    } finally {
      await client.close();
    }
  });

  it(
    'un turno propio llega al cliente con su origen y su disparo, y se guarda marcado',
    { timeout: 20_000 },
    async () => {
      let reply: LLMResponse = { text: 'Buenas. ¿Seguimos con lo de ayer?', emotion: 'divertida' };
      // Con `toolScript` el modelo sabe usar herramientas: si el turno propio
      // se las diera, quedaría anotado.
      const cloud = makeFakeLLM('llm:cloud-fake', { response: () => reply, toolScript: [] });
      const local = makeFakeLLM('llm:local-fake');
      const route = vi.fn(() => Promise.resolve<LLMTier>('local'));
      result = await bootstrap({
        port: 0,
        config: loadFixtureConfig(),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: (loader) => {
          withFakes({ cloud, local })(loader);
          loader.register('HybridRouter', () => ({ id: 'router:fake', route }));
        },
      });
      const { ownTurn } = result;

      // Apagada, que es como arranca, no abre nada.
      await expect(ownTurn('greeting')).resolves.toEqual({ opened: false, reason: 'regulator' });
      // Encendida y sin nadie conectado, tampoco (ADR 0036 §10).
      await result.bus.emit('initiative:set', { level: 'normal', userId: 'me' });
      await expect(ownTurn('greeting')).resolves.toEqual({ opened: false, reason: 'no-client' });
      expect(cloud.requests).toEqual([]);

      const client = new WebSocketTransport({
        url: `ws://127.0.0.1:${result.transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
      const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
      const accepted: EventMap['turn:accepted'][] = [];
      const ended: EventMap['turn:ended'][] = [];
      const responded: EventMap['llm:responded'][] = [];
      const failed: EventMap['llm:failed'][] = [];
      clientBus.on('turn:accepted', (p) => {
        accepted.push(p);
      });
      clientBus.on('turn:ended', (p) => {
        ended.push(p);
      });
      clientBus.on('llm:responded', (p) => {
        responded.push(p);
      });
      clientBus.on('llm:failed', (p) => {
        failed.push(p);
      });

      try {
        await waitFor(() => result?.transport.clientCount === 1);

        const spoken = await ownTurn('greeting');
        if (!spoken.opened) throw new Error(`el turno propio no se abrió: ${spoken.reason}`);
        expect(spoken.outcome).toBe('replied');
        await waitFor(() => ended.length === 1);
        // Los tres eventos son del mismo turno, el que devolvió la llamada.
        const tag = { turnId: spoken.turnId, origin: 'shiro' };
        const trigger = { kind: 'greeting', sense: 'app' };
        expect(accepted).toMatchObject([{ ...tag, trigger }]);
        expect(responded).toMatchObject([
          { ...tag, text: reply.text, emotion: 'divertida', tier: 'cloud', trigger },
        ]);
        expect(ended).toMatchObject([{ ...tag, outcome: 'replied' }]);
        // Sin router, sin herramientas y con permiso para callar.
        expect(route).not.toHaveBeenCalled();
        expect(cloud.toolRequests).toEqual([]);
        expect(cloud.requests).toMatchObject([{ allowSilent: true }]);
        expect(local.requests).toEqual([]);
        // En la memoria queda lo que dijo, marcado, y ningún mensaje del dueño.
        const saved = await result.orchestrator.getModules().memory.getRecent('default', 5);
        expect(saved).toMatchObject([
          { role: 'assistant', text: reply.text, metadata: { origin: 'shiro', trigger } },
        ]);

        // Si el modelo decide callar, al cliente no le llega nada que enseñar.
        reply = { text: '', silent: true };
        await expect(ownTurn('return')).resolves.toMatchObject({ opened: true, outcome: 'silent' });
        await waitFor(() => ended.length === 2);
        expect(ended[1]).toMatchObject({ origin: 'shiro', outcome: 'silent' });
        expect(responded).toHaveLength(1);
        expect(failed).toEqual([]);
        await expect(
          result.orchestrator.getModules().memory.getRecent('default', 5),
        ).resolves.toHaveLength(1);
      } finally {
        await client.close();
      }
    },
  );

  it('con la voz del sistema como voz activa, los avisos sin gasto usan esa misma', async () => {
    const created: unknown[] = [];
    const config = loadFixtureConfig();
    config.modules.tts = { active: 'SystemTTS', config: { voice: 'Helena', speed: 1.2 } };
    result = await bootstrap({
      port: 0,
      config,
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: (loader) => {
        withFakes()(loader);
        loader.register('SystemTTS', (cfg, deps) => {
          created.push(cfg);
          return new SystemTTS(cfg, deps);
        });
      },
    });

    expect(result.reminders).toBeDefined();
    // Una sola instancia, la activa: otra creada aparte para el tope
    // hablaría con la voz por defecto, no con la configurada.
    expect(created).toEqual([{ voice: 'Helena', speed: 1.2 }]);
  });

  it('crea y dice un recordatorio una sola vez con la iniciativa apagada', async () => {
    const reply: LLMResponse = { text: 'Acuérdate de sacar la pizza.', emotion: 'neutral' };
    const cloud = makeFakeLLM('llm:cloud-fake', {
      response: reply,
      toolScript: [{ name: 'reminders_create', args: { text: 'sacar la pizza', in_seconds: 1 } }],
    });
    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: withFakes({ cloud, tier: 'cloud' }),
    });
    const { presence, reminders, transport } = result;
    expect(reminders).toBeDefined();
    const client = new WebSocketTransport({
      url: `ws://127.0.0.1:${transport.port}/bus`,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
    const accepted: EventMap['turn:accepted'][] = [];
    const responded: EventMap['llm:responded'][] = [];
    const ended: EventMap['turn:ended'][] = [];
    clientBus.on('turn:accepted', (p) => {
      accepted.push(p);
    });
    clientBus.on('llm:responded', (p) => {
      responded.push(p);
    });
    clientBus.on('turn:ended', (p) => {
      ended.push(p);
    });

    try {
      await waitFor(() => client.getState() === 'open');
      await clientBus.emit('presence:reported', {
        visible: true,
        muted: false,
        composing: false,
        userId: 'me',
      });
      await waitFor(() => presence.get().inFront);
      await clientBus.emit('user:message', { text: 'Recuérdame sacar la pizza', userId: 'me' });
      await waitFor(() => ended.length === 1);

      expect(cloud.toolRequests).toHaveLength(1);
      expect(cloud.toolRequests[0]?.tools.map(({ name }) => name)).toEqual(
        expect.arrayContaining(['reminders_create', 'reminders_list', 'reminders_cancel']),
      );
      expect(cloud.toolOutcomes).toMatchObject([{ name: 'reminders_create', ok: true }]);

      // El temporizador de un segundo vence; el tic se da a mano, sin esperar
      // a la vuelta de cinco segundos.
      await new Promise((resolve) => setTimeout(resolve, 1100));
      reminders?.tick();
      await waitFor(() => ended.length === 2);

      const tag = { turnId: accepted[1]?.turnId, origin: 'shiro' };
      const trigger = { kind: 'reminder', sense: 'clock' };
      expect(accepted[1]).toMatchObject({ ...tag, trigger });
      expect(responded[1]).toMatchObject({ ...tag, trigger, text: reply.text });
      expect(ended[1]).toMatchObject({ ...tag, outcome: 'replied' });
      expect(cloud.toolRequests).toHaveLength(1);
      expect(cloud.requests).toHaveLength(1);
      expect(cloud.requests[0]).not.toHaveProperty('allowSilent');

      reminders?.tick();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(accepted).toHaveLength(2);
    } finally {
      await client.close();
    }
    // Espera un segundo de reloj a que venza el temporizador: margen de sobra
    // para una máquina lenta.
  }, 15_000);

  it.each([
    { name: 'con la ventana a la vista, un recordatorio no pide la notificación', visible: true },
    { name: 'sin la ventana a la vista, la pide con lo que dijo en el chat', visible: false },
  ])(
    '$name',
    async ({ visible }) => {
      const reply: LLMResponse = { text: 'Acuérdate de sacar la pizza.', emotion: 'neutral' };
      const cloud = makeFakeLLM('llm:cloud-fake', {
        response: reply,
        toolScript: [{ name: 'reminders_create', args: { text: 'sacar la pizza', in_seconds: 1 } }],
      });
      result = await bootstrap({
        port: 0,
        config: loadFixtureConfig(),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes({ cloud, tier: 'cloud' }),
      });
      const { presence, reminders, transport } = result;
      const client = new WebSocketTransport({
        url: `ws://127.0.0.1:${transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
      const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
      const responded: EventMap['llm:responded'][] = [];
      const ended: EventMap['turn:ended'][] = [];
      const notices: EventMap['notice:raised'][] = [];
      clientBus.on('llm:responded', (p) => {
        responded.push(p);
      });
      clientBus.on('turn:ended', (p) => {
        ended.push(p);
      });
      clientBus.on('notice:raised', (p) => {
        notices.push(p);
      });
      const report = (shown: boolean) =>
        clientBus.emit('presence:reported', {
          visible: shown,
          muted: false,
          composing: false,
          userId: 'me',
        });

      try {
        await waitFor(() => client.getState() === 'open');
        await report(true);
        await waitFor(() => presence.get().inFront);
        // El primer tic da por vencido con la app cerrada lo que ya tocaba y
        // lo deja para la llegada: se gasta antes de crear el recordatorio.
        reminders?.tick();
        await clientBus.emit('user:message', { text: 'Recuérdame sacar la pizza', userId: 'me' });
        await waitFor(() => ended.length === 1);
        await report(visible);
        await waitFor(() => presence.get().inFront === visible);

        await new Promise((resolve) => setTimeout(resolve, 1100));
        reminders?.tick();
        await waitFor(() => ended.length === 2);
        expect(responded[1]).toMatchObject({ trigger: { kind: 'reminder' }, text: reply.text });
        if (visible) {
          // No debe llegar ninguno: se le da un momento por si llegara.
          await new Promise((resolve) => setTimeout(resolve, 50));
          expect(notices).toEqual([]);
        } else {
          await waitFor(() => notices.length === 1);
          expect(notices[0]).toMatchObject({
            importance: 'normal',
            channel: 'desktop',
            text: reply.text,
            turnId: responded[1]?.turnId,
          });
        }
      } finally {
        await client.close();
      }
    },
    15_000,
  );

  it('con el bloque notices mal escrito no arranca', async () => {
    const config = ModulesConfigSchema.parse({
      ...loadFixtureConfig(),
      notices: { desktop: { enable: false } },
    });
    await expect(
      bootstrap({
        port: 0,
        config,
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes({}),
      }),
    ).rejects.toThrow(NoticesConfigError);
  });

  it.each([
    { name: 'con iniciativa normal, Shiro saluda al abrir la app', enabled: true },
    { name: 'con la iniciativa apagada por defecto, Shiro no abre un turno', enabled: false },
  ])('$name', async ({ enabled }) => {
    const defaults = loadFixtureConfig();
    const config = enabled
      ? ModulesConfigSchema.parse({ ...defaults, initiative: { level: 'normal', judge: 'none' } })
      : defaults;
    result = await bootstrap({
      port: 0,
      config,
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: withFakes(),
    });
    const { bus, presence, transport, triggers } = result;
    const accepted: EventMap['turn:accepted'][] = [];
    const ended: EventMap['turn:ended'][] = [];
    bus.on('turn:accepted', (event) => {
      accepted.push(event);
    });
    bus.on('turn:ended', (event) => {
      ended.push(event);
    });
    const client = new WebSocketTransport({
      url: `ws://127.0.0.1:${transport.port}/bus`,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });

    try {
      await waitFor(() => client.getState() === 'open');
      await clientBus.emit('presence:reported', {
        visible: true,
        muted: false,
        composing: false,
        userId: 'me',
      });
      await waitFor(() => presence.get().inFront);

      // El saludo se anuncia en el bus del servidor al encolarse, durante el tic.
      triggers.tick();
      if (!enabled) {
        // Un margen corto: con la iniciativa apagada no hay nada que esperar.
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(accepted).toHaveLength(0);
        return;
      }

      await waitFor(() => accepted.length > 0);
      expect(accepted).toMatchObject([{ origin: 'shiro', trigger: { kind: 'greeting' } }]);
      await waitFor(() => ended.length > 0);
      expect(ended).toMatchObject([
        { turnId: accepted[0]?.turnId, origin: 'shiro', outcome: 'replied' },
      ]);

      triggers.tick();
      expect(accepted).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it(
    'con una fecha apuntada para hoy, el saludo sale por el apunte y lo deja anotado',
    { timeout: 20_000 },
    async () => {
      const cloud = makeFakeLLM('llm:cloud-fake', {
        response: { text: 'Hoy es el examen de redes. Suerte.', emotion: 'neutral' },
      });
      result = await bootstrap({
        port: 0,
        config: ModulesConfigSchema.parse({
          ...loadFixtureConfig(),
          initiative: { level: 'normal', judge: 'none' },
        }),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes({ cloud }),
      });
      const { bus, presence, transport, triggers } = result;
      const memory = result.orchestrator.getModules().memory;
      if (!(memory instanceof MemoryManager)) throw new Error('la memoria no es MemoryManager');
      const now = new Date();
      const seeded = memory.notes.apply(
        [{ op: 'open', kind: 'date', text: 'Examen de redes.', dueOn: localDay(now) }],
        { today: localDay(now), now },
      );
      expect(seeded.opened).toHaveLength(1);

      const accepted: EventMap['turn:accepted'][] = [];
      const ended: EventMap['turn:ended'][] = [];
      bus.on('turn:accepted', (event) => {
        accepted.push(event);
      });
      bus.on('turn:ended', (event) => {
        ended.push(event);
      });
      const client = new WebSocketTransport({
        url: `ws://127.0.0.1:${transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
      const clientBus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
      const reported: EventMap['notes:reported'][] = [];
      clientBus.on('notes:reported', (event) => {
        reported.push(event);
      });

      try {
        await waitFor(() => client.getState() === 'open');
        await clientBus.emit('presence:reported', {
          visible: true,
          muted: false,
          composing: false,
          userId: 'me',
        });
        await waitFor(() => presence.get().inFront);

        triggers.tick();
        await waitFor(() => ended.length > 0);
        // Un solo turno, y es el del apunte: ocupa el sitio del saludo.
        expect(accepted).toMatchObject([
          { origin: 'shiro', trigger: { kind: 'date', sense: 'memory' } },
        ]);
        expect(ended).toMatchObject([{ origin: 'shiro', outcome: 'replied' }]);
        const context = cloud.requests.at(-1)?.context ?? '';
        expect(context).toContain('- Motivo: el usuario acaba de abrir la app, y tienes apuntada');
        expect(context).toContain('- Tu apunte: Fecha, ');
        expect(context).toContain('Examen de redes.');

        // Queda anotado como sacado y la app recibe la lista al día.
        await waitFor(() => reported.at(-1)?.notes[0]?.raiseCount === 1);
        expect(memory.notes.open()).toMatchObject([{ kind: 'date', raiseCount: 1 }]);
      } finally {
        await client.close();
      }
    },
  );

  // P-11a: `npm run backup` anota cada copia al lado de la memoria.
  it('el informe de salud lleva la fecha de la última copia de la memoria', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shiro-bootstrap-backup-'));
    tempDirs.push(dataDir);
    const record = { at: '2026-11-19T10:00:00.000Z', complete: false, lastCompleteAt: null };
    writeFileSync(
      join(dataDir, 'last-backup.json'),
      JSON.stringify({ ...record, name: '20261119T100000Z', turns: 3 }),
    );
    const dbPath = join(dataDir, 'memory.db').replaceAll('\\', '/');
    const yaml = FIXTURE_YAML.replace(`db_path: ':memory:'`, `db_path: '${dbPath}'`);
    expect(yaml).not.toBe(FIXTURE_YAML);

    result = await bootstrap({
      port: 0,
      config: ModulesConfigSchema.parse(parseYaml(yaml)),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
    });
    const reports: EventMap['system:health'][] = [];
    result.bus.on('system:health', (report) => {
      reports.push(report);
    });
    await result.bus.emit('system:health-check', {});

    await waitFor(() => reports.length > 0, { timeoutMs: 8000 });
    expect(reports[0]?.lastBackup).toEqual(record);
  }, 15_000);

  it('un fallo de clave de la nube vuelve a emitir system:health con el problema', async () => {
    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
    });
    const reports: EventMap['system:health'][] = [];
    result.bus.on('system:health', (report) => {
      reports.push(report);
    });

    await result.bus.emit('llm:failed', {
      reason: 'auth',
      tier: 'cloud',
      userId: 'me',
      turnId: 't1',
    });

    await waitFor(() => reports.some((report) => report.readiness?.cloud === 'auth'), {
      timeoutMs: 8000,
    });
  }, 15_000);

  it('arranca, registra mocks, emite bus:ready', async () => {
    const readyEvents: { startedAt: string }[] = [];

    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
    });

    // bus:ready ya se emitió durante init — nos suscribimos después,
    // así que verificamos los módulos cargados en su lugar.
    const modules = result.orchestrator.getModules();
    // LLMs, Router, Memory, STT, TTS y Avatar son ya implementaciones reales.
    // El ping del microservicio Whisper y la API key de ElevenLabs solo se
    // verifican al usarse — la instanciación no requiere conectividad.
    expect(modules.llmLocal.id).toMatch(/^llm:ollama:/);
    expect(modules.llmCloud.id).toMatch(/^llm:anthropic:/);
    expect(modules.router.id).toBe('router:hybrid');
    expect(modules.stt.id).toBe('stt:whisper');
    // El slot tts del orchestrator es el primary (ElevenLabsTTS); el
    // pipeline en realidad recibe un `TtsWithFallback` que el bootstrap
    // construye aparte y envuelve primary + SystemTTS. El módulo del
    // orchestrator es solo el primary.
    expect(modules.tts.id).toBe('tts:elevenlabs:mock');
    expect(modules.memory.id).toBe('memory:manager:default');
    // Live2DAvatar es lógico server-side — el render real vive en el
    // cliente desktop (siguiente PR del hito). Ver ADR 0021.
    expect(modules.avatar.id).toBe('avatar:live2d');

    // El transport está escuchando.
    expect(result.transport.port).toBeGreaterThan(0);

    // El personaje está cargado y el systemPrompt pre-construido.
    expect(result.character.identity.name).toBe('Shiro');
    expect(result.systemPrompt).toMatch(/Eres Shiro/);

    // Comprueba que bus:ready se pueda re-emitir sin error tras `on`.
    result.bus.on('bus:ready', (p) => {
      readyEvents.push(p);
    });
    await result.bus.emit('bus:ready', { startedAt: '2026-05-27T00:00:00.000Z' });
    expect(readyEvents).toHaveLength(1);
  });

  it(
    'un cliente conectado recibe la cadena completa al emitir user:message',
    { timeout: 20_000 },
    async () => {
      result = await bootstrap({
        port: 0,
        config: loadFixtureConfig(),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes({
          local: makeFakeLLM('llm:local-fake', {
            response: { text: 'respuesta del modelo falso', emotion: 'divertida' },
          }),
        }),
      });

      const clientTransport = new WebSocketTransport({
        url: `ws://localhost:${result.transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
      const clientBus = new EventBus<EventMap>({
        logger: makeLogger(),
        transports: [clientTransport],
      });

      await waitFor(() => clientTransport.getState() === 'open');

      const routed: EventMap['router:routed'][] = [];
      const responded: EventMap['llm:responded'][] = [];
      const failed: EventMap['llm:failed'][] = [];
      clientBus.on('llm:failed', (p) => {
        failed.push(p);
      });
      // Tras el LLM, el server o bien emite `tts:audio` (cadena TTS OK)
      // o `tts:audio-ended` (cadena TTS entera falló). Cualquiera de las
      // dos cierra el turno desde el punto de vista del server.
      let turnFinished = false;
      clientBus.on('router:routed', (p) => {
        routed.push(p);
      });
      clientBus.on('llm:responded', (p) => {
        responded.push(p);
      });
      clientBus.on('tts:audio', () => {
        turnFinished = true;
      });
      clientBus.on('tts:audio-ended', () => {
        turnFinished = true;
      });

      await clientBus.emit('user:message', { text: 'hola Shiro', userId: 'me' });

      await waitFor(() => turnFinished, { timeoutMs: 15_000 });

      expect(routed).toHaveLength(1);
      expect(routed[0]).toMatchObject({ tier: 'local', userId: 'me' });

      // La respuesta es la del modelo, no la frase de error: si el camino
      // normal se rompe, este test falla.
      expect(failed).toHaveLength(0);
      expect(responded).toHaveLength(1);
      expect(responded[0]).toMatchObject({
        text: 'respuesta del modelo falso',
        emotion: 'divertida',
        tier: 'local',
        userId: 'me',
      });

      // Esa respuesta se puede volver a oír; algo que no dijo, no.
      const ended: EventMap['turn:ended'][] = [];
      clientBus.on('turn:ended', (p) => {
        if (p.origin === 'system') ended.push(p);
      });
      const repeat = { text: 'respuesta del modelo falso', userId: 'me' };
      await clientBus.emit('tts:repeat', { ...repeat, turnId: 'otra-vez' });
      await clientBus.emit('tts:repeat', { ...repeat, turnId: 'nunca', text: 'no lo dije' });
      await waitFor(() => ended.length === 2, { timeoutMs: 15_000 });
      expect(ended).toMatchObject([
        // Sin claves, la voz depende de si este equipo tiene la del sistema.
        { turnId: 'otra-vez', outcome: expect.stringMatching(/^(replied|failed)$/) as string },
        { turnId: 'nunca', outcome: 'silent' },
      ]);
      expect(responded).toHaveLength(1);

      await clientTransport.close();
    },
  );

  it(
    'el permiso de una herramienta va y vuelve por el WebSocket',
    { timeout: 20_000 },
    async () => {
      const llmCloud = makeFakeLLM('llm:cloud-fake', {
        toolScript: [{ name: 'fs_write', args: { path: 'nota.txt', content: 'x' } }],
        response: { text: 'vale, no lo toco', emotion: 'neutral' },
      });
      result = await bootstrap({
        port: 0,
        config: loadFixtureConfig(),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes({ cloud: llmCloud, tier: 'cloud' }),
      });

      const clientTransport = new WebSocketTransport({
        url: `ws://localhost:${result.transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
      const clientBus = new EventBus<EventMap>({
        logger: makeLogger(),
        transports: [clientTransport],
      });
      await waitFor(() => clientTransport.getState() === 'open');

      // El cliente dice que no: así la herramienta de verdad no escribe nada.
      const requests: EventMap['tool:requires-approval'][] = [];
      clientBus.on('tool:requires-approval', (p) => {
        requests.push(p);
        void clientBus.emit('tool:approval', {
          requestId: p.requestId,
          approved: false,
          userId: p.userId,
        });
      });
      const responded: EventMap['llm:responded'][] = [];
      clientBus.on('llm:responded', (p) => {
        responded.push(p);
      });

      await clientBus.emit('user:message', { text: 'escribe nota.txt', userId: 'me' });
      await waitFor(() => responded.length === 1, { timeoutMs: 15_000 });

      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({ toolId: 'fs:write', toolName: 'fs_write', userId: 'me' });
      expect(llmCloud.toolOutcomes).toHaveLength(1);
      expect(llmCloud.toolOutcomes[0]).toMatchObject({ name: 'fs_write', ok: false });
      expect(llmCloud.toolOutcomes[0]?.output).toMatch(/no aprobó/);
      expect(responded[0]).toMatchObject({ text: 'vale, no lo toco', tier: 'cloud' });

      await clientTransport.close();
    },
  );

  it(
    'un cliente que conecta después recibe lo hablado, aunque Letta no esté',
    { timeout: 30_000 },
    async () => {
      result = await bootstrap({
        port: 0,
        config: loadFixtureConfig(),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes(),
      });
      const url = `ws://localhost:${result.transport.port}/bus`;
      const connect = (): { bus: EventBus<EventMap>; transport: WebSocketTransport } => {
        const transport = new WebSocketTransport({
          url,
          logger: makeLogger(),
          webSocketCtor: WebSocket as unknown as WebSocketCtor,
        });
        return {
          bus: new EventBus<EventMap>({ logger: makeLogger(), transports: [transport] }),
          transport,
        };
      };

      // El cliente habla como «me»; la config del servidor dice «default».
      const first = connect();
      await waitFor(() => first.transport.getState() === 'open');
      let turnFinished = false;
      first.bus.on('tts:audio', () => {
        turnFinished = true;
      });
      first.bus.on('tts:audio-ended', () => {
        turnFinished = true;
      });
      await first.bus.emit('user:message', { text: 'recuerda esto', userId: 'me' });
      await waitFor(() => turnFinished, { timeoutMs: 15_000 });

      const second = connect();
      const snapshots: EventMap['memory:snapshot'][] = [];
      second.bus.on('memory:snapshot', (payload) => {
        snapshots.push(payload);
      });
      await waitFor(() => snapshots.length > 0, { timeoutMs: 5_000 });

      const texts = snapshots[0]?.entries.map((entry) => entry.text) ?? [];
      expect(texts).toContain('recuerda esto');
      expect(texts).toContain('llm:local-fake responde');

      await first.transport.close();
      await second.transport.close();
    },
  );

  it(
    'un cliente que conecta a mitad de un turno sabe cuál sigue sin contestar',
    { timeout: 30_000 },
    async () => {
      let answer = (): void => undefined;
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const slow = makeFakeLLM('llm:local-fake');
      const generate = slow.generate.bind(slow);
      slow.generate = async (options) => {
        await answered;
        return generate(options);
      };
      result = await bootstrap({
        port: 0,
        config: loadFixtureConfig(),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes({ local: slow }),
      });
      const url = `ws://localhost:${result.transport.port}/bus`;
      const connect = (): { bus: EventBus<EventMap>; transport: WebSocketTransport } => {
        const transport = new WebSocketTransport({
          url,
          logger: makeLogger(),
          webSocketCtor: WebSocket as unknown as WebSocketCtor,
        });
        return {
          bus: new EventBus<EventMap>({ logger: makeLogger(), transports: [transport] }),
          transport,
        };
      };

      const first = connect();
      let empty: EventMap['memory:snapshot'] | undefined;
      first.bus.on('memory:snapshot', (payload) => {
        empty ??= payload;
      });
      let turnId = '';
      let ended = false;
      first.bus.on('turn:accepted', (payload) => {
        turnId = payload.turnId;
      });
      first.bus.on('turn:ended', () => {
        ended = true;
      });
      await waitFor(() => first.transport.getState() === 'open');
      // También con la memoria vacía: que no haya nada es una respuesta.
      await waitFor(() => empty !== undefined);
      expect(empty).toMatchObject({ entries: [], pendingTurnIds: [] });
      await first.bus.emit('user:message', { text: 'piénsalo', userId: 'me' });
      await waitFor(() => turnId !== '');

      const snapshotOf = async (): Promise<EventMap['memory:snapshot'] | undefined> => {
        const client = connect();
        let snapshot: EventMap['memory:snapshot'] | undefined;
        client.bus.on('memory:snapshot', (payload) => {
          snapshot = payload;
        });
        await waitFor(() => snapshot !== undefined, { timeoutMs: 5_000 });
        await client.transport.close();
        return snapshot;
      };
      const during = await snapshotOf();
      expect(during?.pendingTurnIds).toEqual([turnId]);
      expect(during?.entries.map(({ id }) => id)).toContain(turnId);

      answer();
      await waitFor(() => ended, { timeoutMs: 15_000 });
      expect((await snapshotOf())?.pendingTurnIds).toEqual([]);
      await first.transport.close();
    },
  );

  it('múltiples clientes reciben los mismos eventos del server', { timeout: 20_000 }, async () => {
    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: withFakes(),
    });

    const url = `ws://localhost:${result.transport.port}/bus`;
    const cliente1 = new WebSocketTransport({
      url,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    const cliente2 = new WebSocketTransport({
      url,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    const bus1 = new EventBus<EventMap>({
      logger: makeLogger(),
      transports: [cliente1],
    });
    const bus2 = new EventBus<EventMap>({
      logger: makeLogger(),
      transports: [cliente2],
    });

    await waitFor(() => cliente1.getState() === 'open' && cliente2.getState() === 'open');

    const r1: EventMap['llm:responded'][] = [];
    const r2: EventMap['llm:responded'][] = [];
    bus1.on('llm:responded', (p) => {
      r1.push(p);
    });
    bus2.on('llm:responded', (p) => {
      r2.push(p);
    });

    await bus1.emit('user:message', { text: 'ping', userId: 'u' });
    await waitFor(() => r1.length === 1 && r2.length === 1, { timeoutMs: 15_000 });

    expect(r1[0]?.text).toBe('llm:local-fake responde');
    expect(r2[0]?.text).toBe('llm:local-fake responde');

    await cliente1.close();
    await cliente2.close();
  });
});

// P-13 (R-059, R-089): el servidor atendía conexiones antes de poner los
// manejadores, y el arranque esperaba a Letta. Un cliente que conectaba en
// ese rato perdía el historial, el estado de los servicios y sus primeros
// mensajes.
describe('core-host bootstrap — arranque ordenado (P-13)', () => {
  let result: BootstrapResult | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (result) {
      await result.shutdown();
      result = null;
    }
  });

  function start(port = 0): Promise<BootstrapResult> {
    return bootstrap({
      port,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
    });
  }

  it('empieza a atender al final, con los manejadores de conexión ya puestos', async () => {
    const order: string[] = [];
    const proto = WebSocketServerTransport.prototype;
    const onConnection = proto.onConnection;
    const acceptConnections = proto.acceptConnections;
    vi.spyOn(proto, 'onConnection').mockImplementation(function (
      this: WebSocketServerTransport,
      handler,
    ) {
      order.push('onConnection');
      onConnection.call(this, handler);
    });
    vi.spyOn(proto, 'acceptConnections').mockImplementation(function (
      this: WebSocketServerTransport,
    ) {
      order.push('acceptConnections');
      acceptConnections.call(this);
    });

    result = await start();

    expect(order.filter((step) => step === 'onConnection').length).toBeGreaterThanOrEqual(2);
    expect(order.at(-1)).toBe('acceptConnections');
    expect(order.filter((step) => step === 'acceptConnections')).toHaveLength(1);
  });

  it(
    'no espera a Letta: aunque la memoria tarde en arrancar, atiende y manda el estado',
    { timeout: 20_000 },
    async () => {
      // El arranque de la memoria (el primer ping a Letta) no termina nunca.
      vi.spyOn(MemoryManager.prototype, 'start').mockReturnValue(new Promise(() => undefined));

      result = await start();

      const transport = new WebSocketTransport({
        url: `ws://localhost:${result.transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
      const bus = new EventBus<EventMap>({ logger: makeLogger(), transports: [transport] });
      const reports: EventMap['system:health'][] = [];
      bus.on('system:health', (report) => {
        reports.push(report);
      });
      await waitFor(() => reports.length > 0, { timeoutMs: 10_000 });

      expect(reports[0]?.services).toBeDefined();
      await transport.close();
    },
  );

  it('con el puerto ocupado falla enseguida, sin arrancar la memoria ni nada más', async () => {
    result = await start();
    const startMemory = vi.spyOn(MemoryManager.prototype, 'start');

    // Una segunda copia en el mismo puerto: es la que tiene que apartarse.
    await expect(start(result.transport.port)).rejects.toMatchObject({ code: 'EADDRINUSE' });

    expect(startMemory).not.toHaveBeenCalled();
  });
});

describe('core-host bootstrap — modelo local caliente', () => {
  let result: BootstrapResult | null = null;

  afterEach(async () => {
    if (result) {
      await result.shutdown();
      result = null;
    }
  });

  function localWithWarmUp(): { local: ILLMModule; warmUp: ReturnType<typeof vi.fn> } {
    const warmUp = vi.fn(() => Promise.resolve());
    return { local: Object.assign(makeFakeLLM('llm:local-fake'), { warmUp }), warmUp };
  }

  it('si se pide, deja cargando el modelo local al arrancar, sin esperarlo', async () => {
    const { local } = localWithWarmUp();
    let loaded: () => void = () => undefined;
    const warmUp = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          loaded = resolve;
        }),
    );
    Object.assign(local, { warmUp });

    // El arranque termina aunque la carga siga en curso.
    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: withFakes({ local }),
      warmUpLocalModel: true,
    });

    expect(warmUp).toHaveBeenCalledTimes(1);
    loaded();
  });

  it.each([
    [
      'lanza',
      (): Promise<void> => {
        throw new Error('boom');
      },
    ],
    ['rechaza', (): Promise<void> => Promise.reject(new Error('boom'))],
  ])('un warmUp que %s no tumba el arranque', async (_how, warmUp) => {
    const local = Object.assign(makeFakeLLM('llm:local-fake'), { warmUp });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      result = await bootstrap({
        port: 0,
        config: loadFixtureConfig(),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes({ local }),
        warmUpLocalModel: true,
      });
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('sin pedirlo, el arranque no toca el modelo local', async () => {
    const { local, warmUp } = localWithWarmUp();

    result = await bootstrap({
      port: 0,
      config: loadFixtureConfig(),
      character: FIXTURE_CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: withFakes({ local }),
    });

    expect(warmUp).not.toHaveBeenCalled();
  });
});

describe('core-host bootstrap — borrar la memoria por el bus (P-11b)', () => {
  let result: BootstrapResult | null = null;

  afterEach(async () => {
    if (result) {
      await result.shutdown();
      result = null;
    }
  });

  it(
    'un cliente pide el recuento, confirma con la ficha y la memoria queda vacía',
    { timeout: 20_000 },
    async () => {
      result = await bootstrap({
        port: 0,
        config: loadFixtureConfig(),
        character: FIXTURE_CHARACTER,
        logger: makeLogger(),
        simulationSpeed: 0,
        registerModules: withFakes(),
      });
      const clientTransport = new WebSocketTransport({
        url: `ws://localhost:${result.transport.port}/bus`,
        logger: makeLogger(),
        webSocketCtor: WebSocket as unknown as WebSocketCtor,
      });
      const clientBus = new EventBus<EventMap>({
        logger: makeLogger(),
        transports: [clientTransport],
      });
      await waitFor(() => clientTransport.getState() === 'open');

      // Un turno, para que haya algo que borrar: el mensaje y la respuesta.
      const responded: EventMap['llm:responded'][] = [];
      clientBus.on('llm:responded', (p) => {
        responded.push(p);
      });
      await clientBus.emit('user:message', { text: 'recuerda esto', userId: 'me' });
      await waitFor(() => responded.length === 1, { timeoutMs: 15_000 });
      const memory = result.orchestrator.getModules().memory;
      await vi.waitFor(async () => {
        expect(await memory.getRecent('default', 10)).toHaveLength(2);
      });

      const previewed: EventMap['memory:clear-previewed'][] = [];
      const cleared: EventMap['memory:cleared'][] = [];
      clientBus.on('memory:clear-previewed', (p) => {
        previewed.push(p);
      });
      clientBus.on('memory:cleared', (p) => {
        cleared.push(p);
      });

      await clientBus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
      await waitFor(() => previewed.length === 1);
      expect(previewed[0]).toMatchObject({ scope: 'all', count: 2 });
      // Con el recuento no se ha borrado nada.
      expect(await memory.getRecent('default', 10)).toHaveLength(2);

      await clientBus.emit('memory:clear', { token: previewed[0]?.token ?? '', userId: 'me' });
      await waitFor(() => cleared.length === 1);

      expect(cleared[0]).toMatchObject({ scope: 'all', deleted: 2 });
      expect(await memory.getRecent('default', 10)).toEqual([]);

      await clientTransport.close();
    },
  );
});
