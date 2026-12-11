/**
 * El ámbito en el turno del dueño (ADR 0037 §6, paso ME-4).
 *
 * La cola dice si un turno es privado o público, y el turno usa la vista de
 * memoria de ese ámbito. Un turno público guarda y lee solo lo público, y va
 * sin apuntes y sin herramientas. Un turno privado que llevó memoria pública
 * en su contexto guarda su respuesta marcada, para que el repaso se la salte
 * (§3).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '@proyecto-shiro/core';
import type {
  EventMap,
  ITTSModule,
  LoadedModules,
  MemoryEntry,
  MemoryScope,
  Note,
  RecentOptions,
} from '@proyecto-shiro/core';
import {
  createPrivateMemoryView,
  createPublicMemoryView,
  type MemoryStore,
} from '../../src/memory/memory-views.js';
import { wireConversationFlow } from '../../src/pipeline/conversation-flow.js';
import { createSystemNotice } from '../../src/pipeline/system-notice.js';
import { createTurnQueue } from '../../src/pipeline/turn-queue.js';
import {
  fakeTool,
  makeFakeLLM,
  makeFakeMemory,
  makeFakeRouter,
  makeLogger,
  makeModules,
  registryWith,
} from '../helpers/pipeline-fakes.js';

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

/** Un almacén de mentira, con lo que ya tuviera guardado. */
function makeStore(seed: readonly MemoryEntry[] = []) {
  const memory = makeFakeMemory();
  memory.saved.push(...seed);
  return {
    saved: memory.saved,
    save: (entry: MemoryEntry) => memory.save(entry),
    getRecent: (userId: string, limit: number, options?: RecentOptions) =>
      memory.getRecent(userId, limit, options),
    countSince: () => memory.saved.length,
  } satisfies MemoryStore & { saved: MemoryEntry[] };
}

function said(id: string, text: string): MemoryEntry {
  return { id, role: 'user', text, timestamp: '2026-12-03T12:00:00.000Z', userId: 'u1' };
}

const exam: Note = {
  id: 'examen',
  kind: 'date',
  text: 'Tiene un examen',
  state: 'open',
  dueOn: '2026-12-04',
  yearly: false,
  importance: 'normal',
  sourceIds: [],
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  raiseCount: 0,
};

interface SetupOptions {
  /** El ámbito que la cola sella en cada turno. Sin él, privado. */
  scope?: () => MemoryScope;
  modules?: Partial<LoadedModules>;
  openNotes?: () => readonly Note[];
  senseLines?: () => readonly string[];
  publicSenseLines?: () => readonly string[];
  now?: () => Date;
  privateSeed?: readonly MemoryEntry[];
  publicSeed?: readonly MemoryEntry[];
  /** Sin vistas: el flujo se queda con la memoria suelta de `modules`. */
  withoutViews?: boolean;
}

function setup(options: SetupOptions = {}) {
  const logger = makeLogger();
  const bus = new EventBus<EventMap>({ logger });
  const privateStore = makeStore(options.privateSeed);
  const publicStore = makeStore(options.publicSeed);
  const privateView = createPrivateMemoryView({
    privateStore,
    publicStore,
    publicSemanticLimit: 2,
    publicTimeoutMs: 500,
    logger,
  });
  const publicView = createPublicMemoryView({ publicStore });
  // Con las vistas puestas, a la memoria suelta no debe llegar nada.
  const loose = makeFakeMemory();
  const llmLocal = makeFakeLLM('llm:local-fake');
  const modules = makeModules({ memory: loose, llmLocal, ...options.modules });
  const ended: EventMap['turn:ended'][] = [];
  bus.on('turn:ended', (payload) => {
    ended.push(payload);
  });
  const turns = createTurnQueue({
    bus,
    logger,
    ...(options.scope !== undefined ? { scope: options.scope } : {}),
  });
  disposers.push(() => {
    turns.dispose();
  });
  disposers.push(
    wireConversationFlow({
      bus,
      modules,
      systemPrompt: 'Eres Shiro.',
      logger,
      simulationSpeed: 0,
      now: options.now ?? (() => new Date(2026, 11, 4, 0, 12)),
      turns,
      ...(options.openNotes !== undefined ? { openNotes: options.openNotes } : {}),
      ...(options.senseLines !== undefined ? { senseLines: options.senseLines } : {}),
      ...(options.publicSenseLines !== undefined
        ? { publicSenseLines: options.publicSenseLines }
        : {}),
      ...(options.withoutViews === true
        ? {}
        : {
            memoryFor: (scope: MemoryScope) => (scope === 'public' ? publicView : privateView),
          }),
    }),
  );
  return { bus, privateStore, publicStore, loose, llmLocal, ended };
}

describe('turno del dueño — ámbito público (ADR 0037 §6)', () => {
  it('guarda el mensaje y la respuesta en el almacén público, y nada en el privado', async () => {
    const { bus, privateStore, publicStore, loose } = setup({ scope: () => 'public' });

    await bus.emit('user:message', { text: 'hola a todos', userId: 'u1' });

    expect(publicStore.saved.map((entry) => entry.role)).toEqual(['user', 'assistant']);
    expect(privateStore.saved).toEqual([]);
    expect(loose.saved).toEqual([]);
  });

  it('solo lee el almacén público, y sin rótulo', async () => {
    const { bus, llmLocal } = setup({
      scope: () => 'public',
      privateSeed: [said('secreto', 'esto es privado')],
      publicSeed: [said('directo', 'esto se dijo en directo')],
    });

    await bus.emit('user:message', { text: 'seguimos', userId: 'u1' });

    const context = llmLocal.requests[0]?.context ?? '';
    expect(context).toContain('- Usuario: esto se dijo en directo');
    expect(context).not.toContain('esto es privado');
    expect(context).not.toContain('en público');
  });

  it.each([
    { scope: 'private', carried: true },
    { scope: 'public', carried: false },
  ] as const)(
    'en un turno $scope, ¿entra lo que saben los sentidos? $carried (ADR 0038 §4)',
    async ({ scope, carried }) => {
      const senseLines = vi.fn(() => [
        'En el equipo del usuario: tiene delante Zoom (una llamada).',
      ]);
      const { bus, llmLocal } = setup({ scope: () => scope, senseLines });

      await bus.emit('user:message', { text: 'hola', userId: 'u1' });

      const context = llmLocal.requests[0]?.context ?? '';
      // Va al final del contexto, con la fecha y la hora.
      expect(
        context.endsWith('\n- En el equipo del usuario: tiene delante Zoom (una llamada).'),
      ).toBe(carried);
      expect(context.includes('Zoom')).toBe(carried);
      // A un turno público ni se le preguntan: por construcción, no por filtro.
      expect(senseLines).toHaveBeenCalledTimes(carried ? 1 : 0);
    },
  );

  it.each(['private', 'public'] as const)(
    'un turno %s lleva lo de los sentidos de su ámbito y no pide lo del otro (ADR 0039 §2)',
    async (scope) => {
      const privateLine = 'En el equipo del usuario: tiene delante Zoom (una llamada).';
      const publicLine = 'El usuario está emitiendo en directo; en la emisión se ve otra escena.';
      const senseLines = vi.fn(() => [privateLine, publicLine]);
      const publicSenseLines = vi.fn(() => [publicLine]);
      const { bus, llmLocal } = setup({ scope: () => scope, senseLines, publicSenseLines });

      await bus.emit('user:message', { text: 'hola', userId: 'u1' });

      const context = llmLocal.requests[0]?.context ?? '';
      expect(context.endsWith(`\n- ${publicLine}`)).toBe(true);
      expect(context.includes('Zoom')).toBe(scope === 'private');
      expect(senseLines).toHaveBeenCalledTimes(scope === 'private' ? 1 : 0);
      expect(publicSenseLines).toHaveBeenCalledTimes(scope === 'public' ? 1 : 0);
    },
  );

  it.each([
    { scope: 'private', carried: true },
    { scope: 'public', carried: false },
  ] as const)('en un turno $scope, ¿entran los apuntes? $carried', async ({ scope, carried }) => {
    const { bus, llmLocal } = setup({ scope: () => scope, openNotes: () => [exam] });

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect((llmLocal.requests[0]?.context ?? '').includes('Tiene un examen')).toBe(carried);
  });

  it.each([
    { scope: 'private', offered: 1 },
    { scope: 'public', offered: 0 },
  ] as const)(
    'a un turno $scope se le ofrecen herramientas $offered veces',
    async ({ scope, offered }) => {
      const llmCloud = makeFakeLLM('llm:cloud-fake', { toolScript: [] });
      const { bus } = setup({
        scope: () => scope,
        modules: {
          router: makeFakeRouter('cloud'),
          llmCloud,
          tools: registryWith([fakeTool()]),
        },
      });

      await bus.emit('user:message', { text: 'lee a.txt', userId: 'u1' });

      expect(llmCloud.toolRequests).toHaveLength(offered);
      expect(llmCloud.requests).toHaveLength(1 - offered);
    },
  );

  it('«hace cuánto» cuenta solo los mensajes públicos; en un turno privado cuentan todos', async () => {
    const clock: { scope: MemoryScope; minute: number } = { scope: 'private', minute: 0 };
    const { bus, llmLocal } = setup({
      scope: () => clock.scope,
      now: () => new Date(2026, 11, 4, 12, clock.minute),
    });
    const lastMessageLine = (turn: number): string | undefined =>
      (llmLocal.requests[turn]?.context ?? '')
        .split('\n')
        .find((line) => line.startsWith('- Último mensaje del usuario'));

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });
    clock.scope = 'public';
    clock.minute = 10;
    await bus.emit('user:message', { text: 'empezamos', userId: 'u1' });
    clock.minute = 15;
    await bus.emit('user:message', { text: 'seguimos', userId: 'u1' });
    clock.scope = 'private';
    clock.minute = 20;
    await bus.emit('user:message', { text: 'ya está', userId: 'u1' });

    // El primer turno público no sabe nada del mensaje privado de antes.
    expect(lastMessageLine(1)).toBeUndefined();
    expect(lastMessageLine(2)).toBe('- Último mensaje del usuario: hace 5 minutos.');
    // El privado sí cuenta el último mensaje público: es del dueño.
    expect(lastMessageLine(3)).toBe('- Último mensaje del usuario: hace 5 minutos.');
  });

  it('sin la vista pública, un turno público falla y no guarda nada', async () => {
    const { bus, loose, ended } = setup({ scope: () => 'public', withoutViews: true });

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect(ended.map((payload) => payload.outcome)).toEqual(['failed']);
    expect(loose.saved).toEqual([]);
  });
});

describe('turno del dueño — memoria pública en un turno privado (ADR 0037 §3)', () => {
  it('la respuesta se guarda marcada, para que el repaso se la salte', async () => {
    const { bus, privateStore, publicStore, llmLocal } = setup({
      publicSeed: [said('directo', 'esto se dijo en directo')],
    });

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect(llmLocal.requests[0]?.context).toContain(
      '- Usuario (en público): esto se dijo en directo',
    );
    expect(privateStore.saved.at(-1)).toMatchObject({
      role: 'assistant',
      metadata: { unreviewable: true },
    });
    expect(publicStore.saved).toHaveLength(1);
  });

  it('sin nada público en el contexto, la respuesta va sin marca', async () => {
    const { bus, privateStore } = setup();

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    const reply = privateStore.saved.at(-1);
    expect(reply?.role).toBe('assistant');
    expect(reply?.metadata).not.toHaveProperty('unreviewable');
  });
});

describe('aviso del sistema — ámbito (ADR 0037 §6)', () => {
  it.each(['private', 'public'] as const)(
    'quien lo guarda recibe el ámbito del turno: %s',
    async (scope) => {
      const logger = makeLogger();
      const bus = new EventBus<EventMap>({ logger });
      const turns = createTurnQueue({ bus, logger, scope: () => scope });
      disposers.push(() => {
        turns.dispose();
      });
      const delivered: unknown[][] = [];
      const notice = createSystemNotice({
        bus,
        turns,
        tts: { id: 'tts:noop' } as ITTSModule,
        audioCache: undefined,
        userId: 'u1',
        simulationSpeed: 0,
        logger,
        onDelivered: (...args) => {
          delivered.push(args);
        },
      });

      await notice('Terminé la propuesta.', 'feliz');

      expect(delivered).toEqual([['Terminé la propuesta.', 'feliz', scope]]);
    },
  );
});
