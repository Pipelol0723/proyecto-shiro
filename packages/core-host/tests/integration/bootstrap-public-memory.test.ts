/**
 * El arranque con los dos almacenes de la memoria y el modo de actividad del
 * dueño (ADR 0037 §6 y §9, ADR 0036 §6).
 *
 * Un cliente de verdad se conecta por WebSocket, pone y quita el modo de
 * directo y habla. Los modelos son dobles; los dos almacenes, los de verdad
 * sobre SQLite en memoria.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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
  type ActivityMode,
  type Character,
  type EventMap,
  type MemoryEntry,
  type ModuleLoader,
  type ModulesConfig,
  type WebSocketCtor,
} from '@proyecto-shiro/core';
import { MemoryManager, PublicMemoryConfigError } from '@proyecto-shiro/core/node';
import { WebSocket } from 'ws';
import { parse as parseYaml } from 'yaml';
import { bootstrap, type BootstrapResult } from '../../src/bootstrap.js';
import { deferred, makeFakeLLM, makeFakeRouter, type FakeLLM } from '../helpers/pipeline-fakes.js';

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

function makeLogger(): Logger {
  return new Logger('error', { module: 'integration' });
}

/** La configuración de prueba, con el YAML retocado y bloques de más. */
function makeConfig(
  options: { yaml?: (yaml: string) => string; extra?: Record<string, unknown> } = {},
): ModulesConfig {
  const yaml = options.yaml?.(FIXTURE_YAML) ?? FIXTURE_YAML;
  return ModulesConfigSchema.parse({ ...(parseYaml(yaml) as object), ...options.extra });
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`waitFor: timeout tras ${timeoutMs}ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const texts = (entries: readonly MemoryEntry[]): string[] => entries.map(({ text }) => text);

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

describe('arranque con memoria pública y modo de actividad', () => {
  let result: BootstrapResult | null = null;
  const clients: WebSocketTransport[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) await client.close();
    if (result) {
      await result.shutdown();
      result = null;
    }
  });

  async function start(
    config: ModulesConfig = makeConfig(),
    port = 0,
  ): Promise<{ server: BootstrapResult; local: FakeLLM }> {
    const local = makeFakeLLM('llm:local-fake', { response: { text: 'Vale.' } });
    result = await bootstrap({
      port,
      config,
      character: CHARACTER,
      logger: makeLogger(),
      simulationSpeed: 0,
      registerModules: (loader: ModuleLoader) => {
        loader.register('OllamaLLM', () => local);
        loader.register('AnthropicLLM', () => makeFakeLLM('llm:cloud-fake'));
        loader.register('HybridRouter', () => makeFakeRouter('local'));
      },
    });
    return { server: result, local };
  }

  function privateMemoryOf(server: BootstrapResult): MemoryManager {
    const memory = server.orchestrator.getModules().memory;
    if (!(memory instanceof MemoryManager)) throw new Error('la memoria no es MemoryManager');
    return memory;
  }

  /** Conecta un cliente y apunta lo que le llega. */
  async function connect(server: BootstrapResult) {
    const client = new WebSocketTransport({
      url: `ws://127.0.0.1:${server.transport.port}/bus`,
      logger: makeLogger(),
      webSocketCtor: WebSocket as unknown as WebSocketCtor,
    });
    clients.push(client);
    const bus = new EventBus<EventMap>({ logger: makeLogger(), transports: [client] });
    const seen = {
      changed: [] as EventMap['presence:changed'][],
      snapshots: [] as EventMap['memory:snapshot'][],
      reported: [] as EventMap['notes:reported'][],
      accepted: [] as EventMap['turn:accepted'][],
      ended: [] as EventMap['turn:ended'][],
      previewed: [] as EventMap['memory:clear-previewed'][],
      cleared: [] as EventMap['memory:cleared'][],
      rejected: [] as EventMap['memory:clear-rejected'][],
    };
    bus.on('presence:changed', (event) => void seen.changed.push(event));
    bus.on('memory:snapshot', (event) => void seen.snapshots.push(event));
    bus.on('notes:reported', (event) => void seen.reported.push(event));
    bus.on('turn:accepted', (event) => void seen.accepted.push(event));
    bus.on('turn:ended', (event) => void seen.ended.push(event));
    bus.on('memory:clear-previewed', (event) => void seen.previewed.push(event));
    bus.on('memory:cleared', (event) => void seen.cleared.push(event));
    bus.on('memory:clear-rejected', (event) => void seen.rejected.push(event));
    await waitFor(() => client.getState() === 'open');
    await waitFor(() => seen.changed.length > 0);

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

  it('rechaza un bloque public inválido antes de abrir el transporte', async () => {
    const config = makeConfig({
      yaml: (yaml) => yaml.replace(`agent_id: 'test-agent-public'`, `modes: ['durmiendo']`),
    });

    await expect(
      // Abrir el transporte fallaría con este puerto: el error de config llega primero.
      bootstrap({ port: -1, config, character: CHARACTER, logger: makeLogger() }),
    ).rejects.toThrow(/^config memory\.public inválida — /);
  });

  it('con los dos almacenes en el mismo agente de Letta no arranca, y suelta el puerto', async () => {
    const { server } = await start();
    const { port } = server.transport;
    await server.shutdown();
    result = null;
    const sameAgent = makeConfig({
      yaml: (yaml) => yaml.replace(`'test-agent-public'`, `'test-agent'`),
    });

    await expect(start(sameAgent, port)).rejects.toThrow(PublicMemoryConfigError);

    const again = await start(makeConfig(), port);
    expect(again.server.transport.port).toBe(port);
  });

  it('con los dos almacenes en el mismo archivo no arranca', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shiro-bootstrap-public-'));
    tempDirs.push(dataDir);
    const dbPath = join(dataDir, 'memory.db').replaceAll('\\', '/');
    const sameFile = makeConfig({
      yaml: (yaml) =>
        yaml
          .replace(`db_path: ':memory:'`, `db_path: '${dbPath}'`)
          .replace(
            `agent_id: 'test-agent-public'`,
            `agent_id: 'test-agent-public'\n        db_path: '${dbPath}'`,
          ),
    });

    await expect(start(sameFile)).rejects.toThrow(/apuntan al mismo archivo/);
  });

  it('con el modo de directo el turno es público: no ve lo privado y se guarda aparte', async () => {
    const { server, local } = await start();
    const privateMemory = privateMemoryOf(server);
    const now = new Date();
    privateMemory.notes.apply(
      [{ op: 'open', kind: 'date', text: 'Examen de redes.', dueOn: localDay(now) }],
      { today: localDay(now), now },
    );
    const client = await connect(server);
    expect(client.changed[0]).toMatchObject({ activity: 'none', scope: 'private' });
    await waitFor(() => client.reported.at(-1)?.notes.length === 1);

    await client.say('Mi clave del wifi es tulipán');
    expect(client.accepted.at(-1)).toMatchObject({ scope: 'private' });

    await client.setMode('streaming');
    expect(client.changed.at(-1)).toMatchObject({ scope: 'public', reason: 'activity' });
    // La app recibe lo del ámbito nuevo, aunque esté vacío: tiene que quitar lo privado.
    await waitFor(() => client.snapshots.at(-1)?.scope === 'public');
    expect(client.snapshots.at(-1)?.entries).toEqual([]);
    await waitFor(() => client.reported.at(-1)?.notes.length === 0);

    await client.say('Hola, chat');
    expect(client.accepted.at(-1)).toMatchObject({ scope: 'public' });
    const publicContext = local.requests.at(-1)?.context ?? '';
    expect(publicContext).not.toContain('tulipán');
    expect(publicContext).not.toContain('Examen de redes');
    expect(texts(await server.publicMemory.getRecent('me', 10))).toEqual(['Hola, chat', 'Vale.']);
    expect(texts(await privateMemory.getRecent('me', 10))).toEqual([
      'Mi clave del wifi es tulipán',
      'Vale.',
    ]);

    await client.setMode('none');
    expect(client.changed.at(-1)).toMatchObject({ scope: 'private' });
    await waitFor(() => client.snapshots.at(-1)?.scope === 'private');
    expect(client.snapshots.at(-1)?.entries.map(({ text, scope }) => [text, scope])).toEqual([
      ['Mi clave del wifi es tulipán', 'private'],
      ['Vale.', 'private'],
      ['Hola, chat', 'public'],
      ['Vale.', 'public'],
    ]);
    await waitFor(() => client.reported.at(-1)?.notes.length === 1);

    // De vuelta en privado, el turno ve los dos almacenes, lo público rotulado.
    await client.say('¿Te acuerdas?');
    const privateContext = local.requests.at(-1)?.context ?? '';
    expect(privateContext).toContain('tulipán');
    expect(privateContext).toContain('Usuario (en público): Hola, chat');
    expect(privateContext).toContain('Examen de redes');
  });

  it('con el modo de directo no se vacía la memoria; sin él se vacían los dos almacenes', async () => {
    const { server } = await start();
    const privateMemory = privateMemoryOf(server);
    const client = await connect(server);
    await client.say('Esto es privado');
    await client.setMode('streaming');
    await client.say('Esto es público');

    await client.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    await waitFor(() => client.rejected.length === 1);
    expect(client.rejected[0]).toMatchObject({ reason: 'public-mode' });
    expect(client.previewed).toEqual([]);

    await client.setMode('none');
    await client.bus.emit('memory:clear-preview', { scope: 'all', userId: 'me' });
    await waitFor(() => client.previewed.length === 1);
    expect(client.previewed[0]).toMatchObject({ count: 4, publicCount: 2 });
    await client.bus.emit('memory:clear', {
      token: client.previewed[0]?.token ?? '',
      userId: 'me',
    });
    await waitFor(() => client.cleared.length === 1);

    expect(client.cleared[0]).toMatchObject({ deleted: 4, publicDeleted: 2 });
    expect(await privateMemory.getRecent('me', 10)).toEqual([]);
    expect(await server.publicMemory.getRecent('me', 10)).toEqual([]);
  });

  // El primero es el control: el mismo montaje, sin modo, sí saluda.
  it.each([
    { mode: 'none', scope: 'private', greets: true },
    // Jugar no hace públicos los turnos (por defecto solo el directo), pero calla lo espontáneo.
    { mode: 'gaming', scope: 'private', greets: false },
    { mode: 'streaming', scope: 'public', greets: false },
  ] as const)('con el modo $mode, ¿Shiro saluda al abrir la app? $greets', async (row) => {
    const { server } = await start(
      makeConfig({ extra: { initiative: { level: 'normal', judge: 'none' } } }),
    );
    const client = await connect(server);
    if (row.mode !== 'none') await client.setMode(row.mode);
    expect(client.changed.at(-1)).toMatchObject({ activity: row.mode, scope: row.scope });
    await client.bus.emit('presence:reported', {
      visible: true,
      muted: false,
      composing: false,
      userId: 'me',
    });
    await waitFor(() => server.presence.get().inFront);

    server.triggers.tick();

    if (row.greets) {
      await waitFor(() => client.accepted.length > 0);
      expect(client.accepted[0]).toMatchObject({ origin: 'shiro', trigger: { kind: 'greeting' } });
    } else {
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(client.accepted).toEqual([]);
    }
  });

  it('un historial privado que aún se leía al poner el modo de directo ya no se manda', async () => {
    const { server } = await start();
    const client = await connect(server);
    await client.say('Mi clave del wifi es tulipán');
    const privateMemory = privateMemoryOf(server);
    const readRecent = privateMemory.getRecent.bind(privateMemory);
    const gate = deferred();
    const slowRead = vi.spyOn(privateMemory, 'getRecent').mockImplementation(async (...args) => {
      await gate.promise;
      return readRecent(...args);
    });
    try {
      // Se conecta en privado y su historial se queda a medio leer.
      const late = await connect(server);
      await client.setMode('streaming');
      await waitFor(() => late.snapshots.at(-1)?.scope === 'public');

      gate.resolve();
      // Un turno entero después, lo que fuera a llegar ya llegó.
      await client.say('Hola, chat');

      expect(late.snapshots.map(({ scope }) => scope)).toEqual(['public']);
    } finally {
      gate.resolve();
      slowRead.mockRestore();
    }
  });

  it('el modo sobrevive a un reinicio: quien conecta recibe solo lo público, que tiene su propio archivo', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shiro-bootstrap-public-'));
    tempDirs.push(dataDir);
    const dbPath = join(dataDir, 'memory.db').replaceAll('\\', '/');
    const config = makeConfig({
      yaml: (yaml) => yaml.replace(`db_path: ':memory:'`, `db_path: '${dbPath}'`),
    });
    const first = await start(config);
    const now = new Date();
    privateMemoryOf(first.server).notes.apply(
      [{ op: 'open', kind: 'date', text: 'Examen de redes.', dueOn: localDay(now) }],
      { today: localDay(now), now },
    );
    const client = await connect(first.server);
    await client.say('Mi clave del wifi es tulipán');
    await client.setMode('streaming');
    await client.say('Hola, chat');
    for (const open of clients.splice(0)) await open.close();
    await first.server.shutdown();
    result = null;
    expect(existsSync(join(dataDir, 'memory-public.db'))).toBe(true);

    const second = await start(config);
    const again = await connect(second.server);

    expect(again.changed[0]).toMatchObject({ activity: 'streaming', scope: 'public' });
    await waitFor(() => again.snapshots.length > 0 && again.reported.length > 0);
    expect(again.snapshots.map(({ scope }) => scope)).toEqual(['public']);
    expect(texts(again.snapshots[0]?.entries ?? [])).toEqual(['Hola, chat', 'Vale.']);
    expect(again.reported.map(({ notes }) => notes)).toEqual([[]]);
  });
});
