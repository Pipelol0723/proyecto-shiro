/**
 * El arranque con los sentidos montados (ADR 0038, pasos SE-1 y SE-3): el del
 * equipo, el de la música y el de Discord llegan a la presencia, a las reglas
 * de callar, al contexto de los turnos y a la app.
 *
 * Un cliente de verdad se conecta por WebSocket. Los modelos son dobles, y el
 * sistema que lee el sentido, uno de mentira con una lectura fija: el
 * servidor pregunta cada cinco segundos como muy seguido, así que cada prueba
 * arranca con la lectura que necesita.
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
  type ModuleLoader,
  type ModulesConfig,
  type WebSocketCtor,
} from '@proyecto-shiro/core';
import {
  SensesConfigError,
  type AudioFlow,
  type AudioReader,
  type AudioSession,
  type ComputerReader,
  type ComputerReading,
  type ObsReader,
  type ObsReading,
} from '@proyecto-shiro/core/node';
import { WebSocket } from 'ws';
import { parse as parseYaml } from 'yaml';
import { bootstrap, type BootstrapResult } from '../../src/bootstrap.js';
import type { BuildSensesOptions } from '../../src/senses/sense-registry.js';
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

const CHARACTER: Character = CharacterSchema.parse({
  version: 1,
  identity: { name: 'Shiro', pronouns: 'ella' },
  personality: { traits: ['curiosa', 'directa'], speech_style: 'natural' },
});

const PROGRAMS = {
  code: { name: 'Visual Studio Code', kind: 'work' },
  zoom: { name: 'Zoom', kind: 'call' },
};
const CODE = 'C:\\Apps\\Code.exe';
const ZOOM = 'C:\\Apps\\Zoom.exe';
const TEN_MINUTES = 10 * 60_000;
const SENSE_LINE = 'En el equipo del usuario:';
/**
 * La pausa tras una conversación para que a Shiro le toque opinar, en estas
 * pruebas. Le toca entre esa pausa y su doble: dos segundos dejan margen a un
 * CI lento.
 */
const PAUSE_MS = 2000;

/** Espera a que a Shiro le toque opinar: pasada la pausa y antes del doble. */
function pause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, PAUSE_MS + 150));
}

function makeLogger(): Logger {
  return new Logger('error', { module: 'integration' });
}

function makeConfig(extra: Record<string, unknown> = {}): ModulesConfig {
  return ModulesConfigSchema.parse({ ...(parseYaml(FIXTURE_YAML) as object), ...extra });
}

/** La configuración con el sentido del equipo encendido. */
function withComputer(extra: Record<string, unknown> = {}): ModulesConfig {
  return makeConfig({ senses: { computer: { enabled: true, programs: PROGRAMS } }, ...extra });
}

function fakeReader(reading: ComputerReading) {
  return {
    start: vi.fn((_signal: AbortSignal) => Promise.resolve()),
    read: vi.fn((_signal: AbortSignal) => Promise.resolve(reading)),
    stop: vi.fn(() => Promise.resolve()),
  } satisfies ComputerReader;
}

/** Un lector de audio de mentira: quién suena y quién tiene un micrófono abierto. */
function fakeAudio(sessions: Partial<Record<AudioFlow, AudioSession[]>>) {
  return {
    start: vi.fn((_signal: AbortSignal) => Promise.resolve()),
    read: vi.fn((flow: AudioFlow, _signal: AbortSignal) => Promise.resolve(sessions[flow] ?? [])),
    stop: vi.fn(() => Promise.resolve()),
  } satisfies AudioReader;
}

/** Un OBS de mentira, con una lectura fija. */
function fakeObs(reading: ObsReading) {
  return {
    start: vi.fn((_signal: AbortSignal) => Promise.resolve()),
    read: vi.fn((_signal: AbortSignal) => Promise.resolve(reading)),
    stop: vi.fn(() => Promise.resolve()),
  } satisfies ObsReader;
}

const OBS_LINE = 'El usuario está emitiendo en directo; en la emisión se ve la escena del juego.';

const IN_A_CALL: AudioSession[] = [{ executable: 'C:\\Apps\\Discord.exe' }];
const SPOTIFY: AudioSession[] = [{ executable: 'C:\\Apps\\Spotify.exe', level: 0.4 }];
const MUSIC_LINE = 'En el equipo del usuario suena música en Spotify.';
const CALL_LINE = 'El usuario está en una llamada de Discord.';

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor: timeout tras ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('arranque con el sentido del equipo', () => {
  let result: BootstrapResult | null = null;
  const clients: WebSocketTransport[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    if (result) {
      await result.shutdown();
      result = null;
    }
  });

  /**
   * Arranca el servidor. `tier` dice qué modelo contesta al dueño: con
   * `cloud`, al local solo le llega el juicio barato.
   */
  async function start(
    config: ModulesConfig,
    computerReader?: ComputerReader,
    fakes: {
      tier?: 'local' | 'cloud';
      local?: FakeLLM;
      cloud?: FakeLLM;
      audioReader?: AudioReader;
      obsReader?: ObsReader;
    } = {},
  ): Promise<{ server: BootstrapResult; local: FakeLLM; cloud: FakeLLM }> {
    const local = fakes.local ?? makeFakeLLM('llm:local-fake', { response: { text: 'Vale.' } });
    const cloud = fakes.cloud ?? makeFakeLLM('llm:cloud-fake', { response: { text: 'Buenas.' } });
    const tier = fakes.tier ?? 'local';
    const senses: BuildSensesOptions = {};
    if (computerReader !== undefined) senses.computerReader = computerReader;
    if (fakes.audioReader !== undefined) senses.audioReader = fakes.audioReader;
    const { obsReader } = fakes;
    if (obsReader !== undefined) senses.obsReader = () => obsReader;
    result = await bootstrap({
      port: 0,
      config,
      character: CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: (loader: ModuleLoader) => {
        loader.register('OllamaLLM', () => local);
        loader.register('AnthropicLLM', () => cloud);
        loader.register('HybridRouter', () => makeFakeRouter(tier));
      },
      senses,
    });
    return { server: result, local, cloud };
  }

  /** Conecta un cliente, con la ventana a la vista, y apunta lo que le llega. */
  async function connect(server: BootstrapResult) {
    const client = new WebSocketTransport({
      url: `ws://127.0.0.1:${server.transport.port}/bus`,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    clients.push(client);
    const bus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
    const seen = {
      senses: [] as EventMap['sense:changed'][],
      changed: [] as EventMap['presence:changed'][],
      accepted: [] as EventMap['turn:accepted'][],
      ended: [] as EventMap['turn:ended'][],
    };
    bus.on('sense:changed', (event) => void seen.senses.push(event));
    bus.on('presence:changed', (event) => void seen.changed.push(event));
    bus.on('turn:accepted', (event) => void seen.accepted.push(event));
    bus.on('turn:ended', (event) => void seen.ended.push(event));
    await waitFor(() => client.getState() === 'open');
    await waitFor(() => seen.changed.length > 0);
    // `muted` sirve de marca: cuando el servidor lo ve cambiar, ya sabe que la
    // ventana está a la vista. Se deja en `false`, que con la voz silenciada
    // Shiro no empieza nada.
    const report = { visible: true, composing: false, userId: 'me' };
    await bus.emit('presence:reported', { ...report, muted: true });
    await waitFor(() => server.presence.get().muted);
    await bus.emit('presence:reported', { ...report, muted: false });
    await waitFor(() => !server.presence.get().muted);

    const say = async (text: string): Promise<void> => {
      const before = seen.ended.length;
      await bus.emit('user:message', { text, userId: 'me' });
      await waitFor(() => seen.ended.length > before);
    };
    const setMode = async (activity: ActivityMode): Promise<void> => {
      const before = seen.changed.length;
      await bus.emit('presence:set', { action: 'activity', activity, userId: 'me' });
      await waitFor(
        () => seen.changed.length > before && seen.changed.at(-1)?.activity === activity,
      );
    };
    return { bus, say, setMode, ...seen };
  }

  const computerOf = (server: BootstrapResult) => server.senses.get('computer');

  it('rechaza un bloque senses inválido antes de abrir el transporte', async () => {
    const config = makeConfig({ senses: { computr: { enabled: true } } });

    await expect(
      // Abrir el transporte fallaría con este puerto: el error de config llega primero.
      bootstrap({ port: -1, config, character: CHARACTER, logger: makeLogger() }),
    ).rejects.toThrow(SensesConfigError);
  });

  it('sin ningún sentido encendido no anuncia nada y todo sigue como antes', async () => {
    const reader = fakeReader({ executable: CODE, idleMs: TEN_MINUTES });
    const { server, local } = await start(makeConfig(), reader);
    const client = await connect(server);

    expect(server.senses.all()).toStrictEqual([]);
    expect(server.presence.get().inFront).toBe(true);
    await client.say('Hola');
    expect(local.requests.at(-1)?.context).not.toContain(SENSE_LINE);
    expect(client.senses).toStrictEqual([]);
    expect(reader.start).not.toHaveBeenCalled();
  });

  it('la app recibe su estado y sus datos, y un turno privado los lleva en su contexto', async () => {
    const { server, local } = await start(
      withComputer(),
      fakeReader({ executable: CODE, idleMs: 0 }),
    );
    const client = await connect(server);
    const facts = { active: true, idle_minutes: 0, program: 'Visual Studio Code', kind: 'work' };

    await waitFor(() => client.senses.at(-1)?.status === 'ok');
    expect(client.senses.at(-1)).toStrictEqual({
      id: 'computer',
      status: 'ok',
      facts,
      userId: 'default',
    });

    await client.say('Hola');
    expect(local.requests.at(-1)?.context).toContain(
      `${SENSE_LINE} tiene delante Visual Studio Code (trabajo); está tocando el teclado o el ratón.`,
    );
  });

  it('un cliente que se conecta con el sentido ya en marcha recibe su estado', async () => {
    const { server } = await start(withComputer(), fakeReader({ executable: CODE, idleMs: 0 }));
    await waitFor(() => computerOf(server)?.status === 'ok');

    // La lectura no cambia: lo que le llegue es el anuncio de la conexión.
    const client = await connect(server);
    await waitFor(() => client.senses.length > 0);

    expect(client.senses.at(-1)).toMatchObject({
      id: 'computer',
      status: 'ok',
      facts: { program: 'Visual Studio Code', kind: 'work' },
    });
  });

  it('con un modo público puesto, ni el turno ni la app llevan sus datos', async () => {
    const { server, local } = await start(
      withComputer(),
      fakeReader({ executable: CODE, idleMs: 0 }),
    );
    const client = await connect(server);
    await waitFor(() => client.senses.at(-1)?.facts !== undefined);

    await client.setMode('streaming');
    // Al cambiar de ámbito se anuncia otra vez, ya sin datos.
    await waitFor(() => client.senses.at(-1)?.facts === undefined);
    expect(client.senses.at(-1)).toStrictEqual({ id: 'computer', status: 'ok', userId: 'default' });
    await client.say('Hola a todos');
    expect(client.accepted.at(-1)).toMatchObject({ scope: 'public' });
    expect(local.requests.at(-1)?.context).not.toContain(SENSE_LINE);

    await client.setMode('none');
    await waitFor(() => client.senses.at(-1)?.facts !== undefined);
    await client.say('Ya en privado');
    expect(local.requests.at(-1)?.context).toContain(SENSE_LINE);
  });

  it('al poner un modo público la app se queda sin sus datos antes de saber del modo', async () => {
    const { server } = await start(withComputer(), fakeReader({ executable: CODE, idleMs: 0 }));
    const client = await connect(server);
    await waitFor(() => client.senses.at(-1)?.facts !== undefined);
    const order: string[] = [];
    client.bus.on(
      'sense:changed',
      ({ facts }) => void order.push(facts === undefined ? 'sin datos' : 'con datos'),
    );
    client.bus.on('presence:changed', ({ scope }) => void order.push(scope));

    await client.setMode('streaming');

    // No espera a que acaben los turnos privados en marcha, que pueden tardar.
    expect(order.slice(0, 2)).toStrictEqual(['sin datos', 'public']);
    expect(order).not.toContain('con datos');
  });

  it('un cliente que se conecta con un modo público puesto recibe el estado sin datos', async () => {
    const { server } = await start(withComputer(), fakeReader({ executable: CODE, idleMs: 0 }));
    const first = await connect(server);
    await waitFor(() => first.senses.at(-1)?.facts !== undefined);
    await first.setMode('streaming');

    const second = await connect(server);
    await waitFor(() => second.senses.length > 0);

    expect(second.senses.filter(({ facts }) => facts !== undefined)).toStrictEqual([]);
    expect(second.senses.at(-1)).toStrictEqual({ id: 'computer', status: 'ok', userId: 'default' });
  });

  it('con in_context en false el modelo no recibe nada, y la presencia y la app siguen igual', async () => {
    const { server, local } = await start(
      withComputer({
        senses: { computer: { enabled: true, in_context: false, programs: PROGRAMS } },
      }),
      fakeReader({ executable: CODE, idleMs: TEN_MINUTES }),
    );
    const client = await connect(server);
    await waitFor(() => client.senses.at(-1)?.status === 'ok');

    expect(server.presence.get().inFront).toBe(false);
    expect(client.senses.at(-1)).toMatchObject({ facts: { program: 'Visual Studio Code' } });
    await client.say('Hola');
    expect(local.requests.at(-1)?.context).not.toContain(SENSE_LINE);
  });

  it('con in_context en false una llamada delante sigue callando a Shiro', async () => {
    const { server, cloud } = await start(
      withComputer({
        initiative: { level: 'normal', judge: 'none' },
        senses: { computer: { enabled: true, in_context: false, programs: PROGRAMS } },
      }),
      fakeReader({ executable: ZOOM, idleMs: 0 }),
    );
    const client = await connect(server);
    await waitFor(() => computerOf(server)?.status === 'ok');

    server.triggers.tick();
    // No hay nada que esperar: se da tiempo de sobra a que el turno se abriera.
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(client.accepted).toStrictEqual([]);
    expect(cloud.requests).toStrictEqual([]);
  });

  it('un rato sin tocar el equipo es no estar delante, hasta que el dueño escribe', async () => {
    const { server } = await start(
      withComputer(),
      fakeReader({ executable: CODE, idleMs: TEN_MINUTES }),
    );
    const client = await connect(server);
    await waitFor(() => computerOf(server)?.status === 'ok');

    // La ventana de la app se ve, pero el equipo lleva diez minutos sin tocarse.
    expect(server.presence.get()).toMatchObject({ connected: true, inFront: false });

    await client.say('Estoy aquí, hablando por voz');
    expect(server.presence.get().inFront).toBe(true);
  });

  it('con una llamada delante, no tocar el equipo no es haberse ido', async () => {
    const { server } = await start(
      withComputer(),
      fakeReader({ executable: ZOOM, idleMs: TEN_MINUTES }),
    );
    await connect(server);
    await waitFor(() => computerOf(server)?.status === 'ok');

    expect(server.presence.get().inFront).toBe(true);
  });

  it('con una llamada delante Shiro no saluda', async () => {
    const { server, cloud } = await start(
      withComputer({ initiative: { level: 'normal', judge: 'none' } }),
      fakeReader({ executable: ZOOM, idleMs: 0 }),
    );
    const client = await connect(server);
    await waitFor(() => computerOf(server)?.status === 'ok');
    expect(server.presence.get().inFront).toBe(true);

    server.triggers.tick();
    // No hay nada que esperar: se da tiempo de sobra a que el turno se abriera.
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(client.accepted).toStrictEqual([]);
    expect(cloud.requests).toStrictEqual([]);
  });

  it('con otro programa delante sí saluda, y el turno propio sabe cuál es', async () => {
    const { server, cloud } = await start(
      withComputer({ initiative: { level: 'normal', judge: 'none' } }),
      fakeReader({ executable: CODE, idleMs: 0 }),
    );
    const client = await connect(server);
    await waitFor(() => computerOf(server)?.status === 'ok');

    server.triggers.tick();
    await waitFor(() => client.ended.length > 0);

    expect(client.accepted).toMatchObject([{ origin: 'shiro', trigger: { kind: 'greeting' } }]);
    expect(cloud.requests.at(-1)?.context).toContain(
      `${SENSE_LINE} tiene delante Visual Studio Code (trabajo)`,
    );
  });

  it('con una llamada delante un recordatorio se dice igual, y su turno sabe qué hay delante', async () => {
    const cloud = makeFakeLLM('llm:cloud-fake', {
      response: { text: 'Acuérdate de sacar la pizza.', emotion: 'neutral' },
      toolScript: [{ name: 'reminders_create', args: { text: 'sacar la pizza', in_seconds: 1 } }],
    });
    const { server } = await start(withComputer(), fakeReader({ executable: ZOOM, idleMs: 0 }), {
      tier: 'cloud',
      cloud,
    });
    const client = await connect(server);
    await waitFor(() => computerOf(server)?.status === 'ok');
    await client.say('Recuérdame sacar la pizza');

    // El temporizador de un segundo vence; el tic se da a mano.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    server.reminders?.tick();
    await waitFor(() => client.ended.length === 2);

    expect(client.accepted.at(-1)).toMatchObject({
      origin: 'shiro',
      trigger: { kind: 'reminder' },
    });
    expect(cloud.requests.at(-1)?.context).toContain(
      `${SENSE_LINE} tiene delante Zoom (una llamada)`,
    );
  }, 15_000);

  it('el juicio barato sabe qué hay delante, y con un modo público ni se le pregunta', async () => {
    // Al local solo le llega el juicio: al dueño le contesta el de la nube.
    const { server, local } = await start(
      withComputer({
        initiative: {
          level: 'normal',
          judge: 'local',
          opinion_after_minutes: PAUSE_MS / 60_000,
          kinds: { greeting: false, opinion: true },
        },
      }),
      fakeReader({ executable: CODE, idleMs: 0 }),
      { tier: 'cloud', local: makeFakeLLM('llm:local-fake', { response: { text: 'No.' } }) },
    );
    const client = await connect(server);
    await waitFor(() => computerOf(server)?.status === 'ok');
    // Gasta el saludo de abrir la app, que aquí está apagado.
    server.triggers.tick();

    await client.setMode('streaming');
    await client.say('Hola a todos');
    await pause();
    server.triggers.tick();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(local.requests).toStrictEqual([]);

    await client.setMode('none');
    await client.say('Ya en privado');
    await pause();
    server.triggers.tick();
    await waitFor(() => local.requests.length > 0);
    expect(local.requests).toHaveLength(1);
    expect(local.requests[0]?.context).toContain(
      `${SENSE_LINE} tiene delante Visual Studio Code (trabajo)`,
    );
  }, 15_000);

  it('un sentido que no arranca queda en failing y todo sigue como si no existiera', async () => {
    const reader = fakeReader({ executable: CODE, idleMs: TEN_MINUTES });
    reader.start.mockRejectedValue(new Error('no se pudieron enlazar las llamadas del sistema'));
    const { server, local } = await start(withComputer(), reader);
    const client = await connect(server);

    await waitFor(() => client.senses.at(-1)?.status === 'failing');
    expect(client.senses.at(-1)).toStrictEqual({
      id: 'computer',
      status: 'failing',
      userId: 'default',
    });
    // Sin datos, el equipo no da a nadie por ausente ni entra en el contexto.
    expect(server.presence.get().inFront).toBe(true);
    await client.say('Hola');
    expect(local.requests.at(-1)?.context).not.toContain(SENSE_LINE);
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('en una llamada de Discord Shiro no saluda, aunque Discord no esté delante', async () => {
    const { server, cloud } = await start(
      makeConfig({
        senses: { discord: { enabled: true } },
        initiative: { level: 'normal', judge: 'none' },
      }),
      undefined,
      { audioReader: fakeAudio({ input: IN_A_CALL }) },
    );
    const client = await connect(server);
    await waitFor(() => server.senses.get('discord')?.status === 'ok');

    server.triggers.tick();
    // No hay nada que esperar: se da tiempo de sobra a que el turno se abriera.
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(client.accepted).toStrictEqual([]);
    expect(cloud.requests).toStrictEqual([]);
  });

  it('con el sentido de Discord encendido y sin llamada, Shiro saluda', async () => {
    const { server } = await start(
      makeConfig({
        senses: { discord: { enabled: true } },
        initiative: { level: 'normal', judge: 'none' },
      }),
      undefined,
      { audioReader: fakeAudio({ input: SPOTIFY }) },
    );
    const client = await connect(server);
    await waitFor(() => server.senses.get('discord')?.status === 'ok');

    server.triggers.tick();
    await waitFor(() => client.ended.length > 0);

    expect(client.accepted).toMatchObject([{ origin: 'shiro', trigger: { kind: 'greeting' } }]);
  });

  it('con in_context en false, una llamada de Discord sigue callando y el modelo no la ve', async () => {
    const { server, local, cloud } = await start(
      makeConfig({
        senses: { discord: { enabled: true, in_context: false } },
        initiative: { level: 'normal', judge: 'none' },
      }),
      undefined,
      { audioReader: fakeAudio({ input: IN_A_CALL }) },
    );
    const client = await connect(server);
    await waitFor(() => server.senses.get('discord')?.status === 'ok');

    server.triggers.tick();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(client.accepted).toStrictEqual([]);
    expect(cloud.requests).toStrictEqual([]);

    await client.say('Hola');
    expect(local.requests.at(-1)?.context).not.toContain(CALL_LINE);
  });

  it('en una llamada de Discord, no tocar el equipo no es haberse ido', async () => {
    const { server } = await start(
      makeConfig({
        senses: { computer: { enabled: true, programs: PROGRAMS }, discord: { enabled: true } },
      }),
      fakeReader({ executable: CODE, idleMs: TEN_MINUTES }),
      { audioReader: fakeAudio({ input: IN_A_CALL }) },
    );
    await connect(server);
    await waitFor(
      () => computerOf(server)?.status === 'ok' && server.senses.get('discord')?.status === 'ok',
    );

    expect(server.presence.get().inFront).toBe(true);
  });

  it('sin llamada, el sentido de Discord no quita que un rato sin tocar el equipo sea haberse ido', async () => {
    const { server } = await start(
      makeConfig({
        senses: { computer: { enabled: true, programs: PROGRAMS }, discord: { enabled: true } },
      }),
      fakeReader({ executable: CODE, idleMs: TEN_MINUTES }),
      { audioReader: fakeAudio({}) },
    );
    await connect(server);
    await waitFor(
      () => computerOf(server)?.status === 'ok' && server.senses.get('discord')?.status === 'ok',
    );

    expect(server.presence.get().inFront).toBe(false);
  });

  it('la música y la llamada llegan a la app y al contexto de un turno privado, y a ninguno con un modo público', async () => {
    const { server, local } = await start(
      makeConfig({ senses: { music: { enabled: true }, discord: { enabled: true } } }),
      undefined,
      { audioReader: fakeAudio({ output: SPOTIFY, input: IN_A_CALL }) },
    );
    const client = await connect(server);
    const last = (id: string) => client.senses.filter((event) => event.id === id).at(-1);
    const shown = () => last('music')?.facts !== undefined && last('discord')?.facts !== undefined;
    await waitFor(shown);
    expect(last('music')).toStrictEqual({
      id: 'music',
      status: 'ok',
      facts: { playing: true, player: 'Spotify' },
      userId: 'default',
    });
    expect(last('discord')).toStrictEqual({
      id: 'discord',
      status: 'ok',
      facts: { in_call: true },
      userId: 'default',
    });

    await client.say('Hola');
    expect(local.requests.at(-1)?.context).toContain(MUSIC_LINE);
    expect(local.requests.at(-1)?.context).toContain(CALL_LINE);

    await client.setMode('streaming');
    await waitFor(() => last('music')?.facts === undefined && last('discord')?.facts === undefined);
    await client.say('Hola a todos');
    expect(client.accepted.at(-1)).toMatchObject({ scope: 'public' });
    expect(local.requests.at(-1)?.context).not.toContain(MUSIC_LINE);
    expect(local.requests.at(-1)?.context).not.toContain(CALL_LINE);
  });

  it('lo de OBS llega a la app y al turno también con un modo público, y lo del equipo no', async () => {
    const scenes = { Juego: { name: 'la escena del juego' } };
    const { server, local } = await start(
      makeConfig({
        senses: {
          computer: { enabled: true, programs: PROGRAMS },
          obs: { enabled: true, scenes },
        },
      }),
      fakeReader({ executable: CODE, idleMs: 0 }),
      { obsReader: fakeObs({ open: true, streaming: true, scene: 'Juego' }) },
    );
    const client = await connect(server);
    const last = (id: string) => client.senses.filter((event) => event.id === id).at(-1);
    await waitFor(() => last('obs')?.facts !== undefined && last('computer')?.facts !== undefined);
    const shown = {
      id: 'obs',
      status: 'ok',
      facts: { streaming: true, scene: 'la escena del juego' },
      userId: 'default',
    };
    expect(last('obs')).toStrictEqual(shown);

    await client.say('Hola');
    expect(local.requests.at(-1)?.context).toContain(SENSE_LINE);
    expect(local.requests.at(-1)?.context).toContain(OBS_LINE);

    await client.setMode('streaming');
    await waitFor(() => last('computer')?.facts === undefined);
    expect(last('obs')).toStrictEqual(shown);
    await client.say('Hola a todos');
    expect(client.accepted.at(-1)).toMatchObject({ scope: 'public' });
    expect(local.requests.at(-1)?.context).toContain(OBS_LINE);
    expect(local.requests.at(-1)?.context).not.toContain(SENSE_LINE);
  });

  it('al apagar el servidor para el sentido', async () => {
    const reader = fakeReader({ executable: CODE, idleMs: 0 });
    const { server } = await start(withComputer(), reader);
    await waitFor(() => computerOf(server)?.status === 'ok');

    await server.shutdown();
    result = null;

    expect(reader.stop).toHaveBeenCalledOnce();
  });
});
