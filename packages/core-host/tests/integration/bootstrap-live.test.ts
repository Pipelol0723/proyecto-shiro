/**
 * El arranque con los directos montados (ADR 0039, paso D-1): el canal del
 * chat solo se conecta con un modo público puesto, y la app se entera de
 * cómo va con `live:changed`.
 *
 * Un cliente de verdad se conecta por WebSocket. El canal es uno de mentira:
 * aquí no se abre ninguna conexión hacia fuera.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CharacterSchema,
  EventBus,
  Logger,
  ModulesConfigSchema,
  WebSocketTransport,
  type ActivityMode,
  type Character,
  type EventMap,
  type IPublicChannel,
  type ModuleLoader,
  type ModulesConfig,
  type WebSocketCtor,
} from '@proyecto-shiro/core';
import { LiveConfigError } from '@proyecto-shiro/core/node';
import { WebSocket } from 'ws';
import { parse as parseYaml } from 'yaml';
import { bootstrap, type BootstrapResult } from '../../src/bootstrap.js';
import { createFakeChannel, type FakeChannel } from '../helpers/fake-channel.js';
import { makeFakeLLM, makeFakeRouter } from '../helpers/pipeline-fakes.js';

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

const CHARACTER: Character = CharacterSchema.parse({
  version: 1,
  identity: { name: 'Shiro', pronouns: 'ella' },
  personality: { traits: ['curiosa', 'directa'], speech_style: 'natural' },
});

type Live = EventMap['live:changed'];

const IDLE = { id: 'twitch', state: 'idle', messagesPerMinute: 0 };

function makeLogger(): Logger {
  return new Logger('error', { module: 'integration' });
}

function makeConfig(live?: Record<string, unknown>): ModulesConfig {
  return ModulesConfigSchema.parse({ ...(parseYaml(FIXTURE_YAML) as object), live });
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor: timeout tras ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('arranque con los directos', () => {
  let result: BootstrapResult | null = null;
  let channel: FakeChannel | undefined;
  const clients: WebSocketTransport[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    if (result) {
      await result.shutdown();
      result = null;
    }
    channel = undefined;
  });

  /**
   * Arranca el servidor con un canal de mentira. Con `'config'`, sin él: el
   * canal es entonces el que diga la configuración.
   */
  async function start(
    config: ModulesConfig,
    liveChannel: ((onChange: () => void) => IPublicChannel) | 'config' = (onChange) => {
      channel = createFakeChannel({ id: 'twitch', onChange });
      return channel;
    },
  ): Promise<BootstrapResult> {
    result = await bootstrap({
      port: 0,
      config,
      character: CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: (loader: ModuleLoader) => {
        loader.register('OllamaLLM', () => makeFakeLLM('llm:local-fake'));
        loader.register('AnthropicLLM', () => makeFakeLLM('llm:cloud-fake'));
        loader.register('HybridRouter', () => makeFakeRouter('local'));
      },
      ...(liveChannel === 'config' ? {} : { liveChannel }),
    });
    return result;
  }

  /** Conecta un cliente y apunta lo que le llega del directo. */
  async function connect(server: BootstrapResult) {
    const client = new WebSocketTransport({
      url: `ws://127.0.0.1:${server.transport.port}/bus`,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    clients.push(client);
    const bus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
    const live: Live[] = [];
    const changed: EventMap['presence:changed'][] = [];
    bus.on('live:changed', (event) => void live.push(event));
    bus.on('presence:changed', (event) => void changed.push(event));
    await waitFor(() => client.getState() === 'open');
    await waitFor(() => live.length > 0 && changed.length > 0);
    const setMode = async (activity: ActivityMode): Promise<void> => {
      await bus.emit('presence:set', { action: 'activity', activity, userId: 'me' });
      await waitFor(() => changed.at(-1)?.activity === activity);
    };
    const state = (): string | undefined => live.at(-1)?.channel?.state;
    return { live, setMode, state };
  }

  it('rechaza un bloque live inválido antes de abrir el transporte', async () => {
    const config = makeConfig({ enabled: true, twich: { enabled: true } });

    await expect(
      // Abrir el transporte fallaría con este puerto: el error de config llega primero.
      bootstrap({ port: -1, config, character: CHARACTER, logger: makeLogger() }),
    ).rejects.toThrow(LiveConfigError);
  });

  it('con la faceta apagada la app lo sabe y no se crea ningún canal', async () => {
    const liveChannel = vi.fn<(onChange: () => void) => IPublicChannel>();
    const server = await start(makeConfig(), liveChannel);
    const client = await connect(server);

    await client.setMode('streaming');

    expect(client.live).toStrictEqual([{ enabled: false, userId: 'default' }]);
    expect(liveChannel).not.toHaveBeenCalled();
  });

  it('con la faceta apagada no crea el canal de Twitch aunque esté encendido', async () => {
    const config = makeConfig({ enabled: false, twitch: { enabled: true, channel: 'alguien' } });
    const server = await start(config, 'config');
    const client = await connect(server);

    await client.setMode('streaming');

    expect(client.live).toStrictEqual([{ enabled: false, userId: 'default' }]);
  });

  it('con Twitch encendido crea su canal, que sin un modo público no se conecta', async () => {
    // Sin modo público el canal no arranca: aquí no se llama a Twitch.
    const config = makeConfig({ enabled: true, twitch: { enabled: true, channel: 'alguien' } });
    const server = await start(config, 'config');
    const client = await connect(server);

    expect(client.live).toStrictEqual([{ enabled: true, channel: IDLE, userId: 'default' }]);
  });

  it('encendida y sin ningún canal encendido, lo dice y no abre nada', async () => {
    // Twitch viene apagado: con la faceta encendida no hay canal que crear.
    const server = await start(makeConfig({ enabled: true }), 'config');
    const client = await connect(server);

    expect(client.live).toStrictEqual([{ enabled: true, userId: 'default' }]);
  });

  it('el canal se conecta al poner un modo público y se desconecta al quitarlo', async () => {
    const server = await start(makeConfig({ enabled: true }));
    const client = await connect(server);
    expect(client.live).toStrictEqual([{ enabled: true, channel: IDLE, userId: 'default' }]);
    expect(channel?.starts).toBe(0);

    await client.setMode('gaming');
    expect(channel?.starts).toBe(0);

    await client.setMode('streaming');
    await waitFor(() => client.state() === 'connected');
    expect(channel?.starts).toBe(1);

    channel?.set('connected', 12);
    await waitFor(() => client.live.at(-1)?.channel?.messagesPerMinute === 12);

    await client.setMode('none');
    await waitFor(() => client.state() === 'idle');
    expect(channel?.stops).toBe(1);
    expect(client.live.at(-1)).toStrictEqual({ enabled: true, channel: IDLE, userId: 'default' });
  });

  it('un cliente que se conecta en pleno directo recibe cómo va el canal', async () => {
    const server = await start(makeConfig({ enabled: true }));
    const first = await connect(server);
    await first.setMode('streaming');
    await waitFor(() => first.state() === 'connected');
    channel?.set('needs-login');
    await waitFor(() => first.state() === 'needs-login');

    const second = await connect(server);

    expect(second.live[0]).toStrictEqual({
      enabled: true,
      channel: { id: 'twitch', state: 'needs-login', messagesPerMinute: 0 },
      userId: 'default',
    });
  });

  it('al apagar el servidor para el canal', async () => {
    const server = await start(makeConfig({ enabled: true }));
    const client = await connect(server);
    await client.setMode('streaming');
    await waitFor(() => client.state() === 'connected');

    await server.shutdown();
    result = null;

    expect(channel?.stops).toBe(1);
    expect(channel?.status().state).toBe('idle');
  });
});
