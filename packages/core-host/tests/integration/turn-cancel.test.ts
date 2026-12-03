/**
 * Cancelar un turno (ADR 0036 §2, paso IN-1): `turn:cancel` para un turno, en
 * la cola o en vuelo.
 *
 * Sin esperas fijas: los turnos se dejan en vuelo con promesas que el test
 * resuelve a mano, y `vi.waitFor` solo sondea hasta que se cumple algo.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '@proyecto-shiro/core';
import type {
  EventMap,
  IRouterModule,
  ITTSModule,
  LLMRequest,
  LoadedModules,
} from '@proyecto-shiro/core';
import { AudioCache } from '../../src/audio/audio-cache.js';
import { dispatchTTS, wireConversationFlow } from '../../src/pipeline/conversation-flow.js';
import {
  deferred,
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

function setup(overrides: Partial<LoadedModules>, audioCache?: AudioCache) {
  const bus = new EventBus<EventMap>({ logger: makeLogger() });
  const memory = makeFakeMemory();
  const modules = makeModules({ memory, ...overrides });
  const responded: EventMap['llm:responded'][] = [];
  const failed: EventMap['llm:failed'][] = [];
  const routed: EventMap['router:routed'][] = [];
  const approvalRequests: EventMap['tool:requires-approval'][] = [];
  const accepted: EventMap['turn:accepted'][] = [];
  const ended: EventMap['turn:ended'][] = [];
  const audios: EventMap['tts:audio'][] = [];
  const audioEnded: EventMap['tts:audio-ended'][] = [];
  const measured: EventMap['turn:measured'][] = [];
  bus.on('turn:measured', (p) => {
    measured.push(p);
  });
  bus.on('llm:responded', (p) => {
    responded.push(p);
  });
  bus.on('llm:failed', (p) => {
    failed.push(p);
  });
  bus.on('router:routed', (p) => {
    routed.push(p);
  });
  bus.on('tool:requires-approval', (p) => {
    approvalRequests.push(p);
  });
  bus.on('turn:accepted', (p) => {
    accepted.push(p);
  });
  bus.on('turn:ended', (p) => {
    ended.push(p);
  });
  bus.on('tts:audio', (p) => {
    audios.push(p);
  });
  bus.on('tts:audio-ended', (p) => {
    audioEnded.push(p);
  });
  disposers.push(
    wireConversationFlow({
      bus,
      modules,
      systemPrompt: 'Eres Shiro.',
      logger: makeLogger(),
      simulationSpeed: 0,
      ...(audioCache !== undefined ? { audioCache } : {}),
    }),
  );
  /** Lo que haría el botón «Detener» con el turno número `index`. */
  const cancel = (index = 0): Promise<void> =>
    bus.emit('turn:cancel', { turnId: accepted[index]?.turnId ?? '', userId: 'u1' });
  const roles = (): string[] => memory.saved.map((entry) => entry.role);
  return {
    bus,
    memory,
    responded,
    failed,
    routed,
    approvalRequests,
    accepted,
    ended,
    audios,
    audioEnded,
    measured,
    cancel,
    roles,
  };
}

/** Como un modelo de verdad: no contesta, y falla cuando le cortan la llamada. */
const hangUntilCut = (request: LLMRequest): Promise<void> =>
  new Promise<void>((_resolve, reject) => {
    request.signal?.addEventListener('abort', () => {
      reject(new Error('llamada cancelada'));
    });
  });

/** Una voz que contesta en el acto. */
const quickTts: ITTSModule = {
  id: 'tts:quick',
  synthesize: () => Promise.resolve({ audio: Buffer.from([1]), mimeType: 'audio/mpeg' }),
};

describe('turn:cancel — con el modelo pensando', () => {
  it('corta la llamada al modelo y el turno acaba como cancelado, sin respuesta ni frase de error', async () => {
    const llmLocal = makeFakeLLM('llm:local-fake', { hold: hangUntilCut });
    const { bus, responded, failed, ended, cancel, roles } = setup({ llmLocal });

    const turn = bus.emit('user:message', { text: 'hola', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmLocal.requests).toHaveLength(1);
    });
    await cancel();
    await turn;

    expect(llmLocal.requests[0]?.signal?.aborted).toBe(true);
    expect(responded).toEqual([]);
    expect(failed).toEqual([]);
    expect(ended).toMatchObject([{ origin: 'user', outcome: 'cancelled' }]);
    // El mensaje del dueño queda en la memoria; respuesta no hubo.
    expect(roles()).toEqual(['user']);
  });

  it('si el modelo no mira la señal, lo que conteste tarde se tira', async () => {
    const gate = deferred();
    const llmLocal = makeFakeLLM('llm:local-fake', { hold: () => gate.promise });
    const { bus, responded, ended, cancel, roles } = setup({ llmLocal });

    const turn = bus.emit('user:message', { text: 'hola', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmLocal.requests).toHaveLength(1);
    });
    await cancel();
    gate.resolve();
    await turn;

    expect(responded).toEqual([]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
    expect(roles()).toEqual(['user']);
  });

  it('un turno de la nube cancelado no pasa al modelo local', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', { hold: hangUntilCut });
    const llmLocal = makeFakeLLM('llm:local-fake');
    const { bus, responded, failed, ended, cancel } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      llmLocal,
    });

    const turn = bus.emit('user:message', { text: 'hola', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmCloud.requests).toHaveLength(1);
    });
    await cancel();
    await turn;

    expect(llmLocal.requests).toEqual([]);
    expect(failed).toEqual([]);
    expect(responded).toEqual([]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
  });
});

describe('turn:cancel — antes de llegar al modelo', () => {
  it('cancelado mientras espera en la cola, su mensaje queda en la memoria y no llega al modelo', async () => {
    const gate = deferred();
    const llmLocal = makeFakeLLM('llm:local-fake', { hold: () => gate.promise });
    const { bus, memory, responded, accepted, ended, cancel } = setup({ llmLocal });

    const first = bus.emit('user:message', { text: 'uno', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmLocal.requests).toHaveLength(1);
    });
    const second = bus.emit('user:message', { text: 'dos', userId: 'u1' });
    await vi.waitFor(() => {
      expect(accepted).toHaveLength(2);
    });
    await cancel(1);
    gate.resolve();
    await Promise.all([first, second]);

    expect(llmLocal.requests).toHaveLength(1);
    expect(responded).toHaveLength(1);
    expect(ended.map((p) => p.outcome)).toEqual(['replied', 'cancelled']);
    expect(memory.saved.map((entry) => `${entry.role}: ${entry.text}`)).toEqual([
      'user: uno',
      'assistant: llm:local-fake responde',
      'user: dos',
    ]);
  });

  it('cancelado mientras se decide qué modelo contesta, no se llama a ninguno', async () => {
    const routing = deferred();
    const gate = deferred();
    const router: IRouterModule = {
      id: 'router:slow',
      route: async () => {
        routing.resolve();
        await gate.promise;
        return 'local';
      },
    };
    const llmLocal = makeFakeLLM('llm:local-fake');
    const { bus, routed, responded, ended, cancel } = setup({ router, llmLocal });

    const turn = bus.emit('user:message', { text: 'hola', userId: 'u1' });
    await routing.promise;
    await cancel();
    gate.resolve();
    await turn;

    expect(routed).toEqual([]);
    expect(llmLocal.requests).toEqual([]);
    expect(responded).toEqual([]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
  });
});

describe('turn:cancel — con herramientas', () => {
  const writeTool = (execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }))) =>
    fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute });

  it('un permiso pendiente se da por rechazado: no se ejecuta ni queda nota en la memoria', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_write', args: { path: 'a.txt', content: 'x' } }],
    });
    const { bus, responded, approvalRequests, ended, cancel, roles } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([writeTool(execute)]),
    });

    const turn = bus.emit('user:message', { text: 'escribe a.txt', userId: 'u1' });
    await vi.waitFor(() => {
      expect(approvalRequests).toHaveLength(1);
    });
    await cancel();
    await turn;

    expect(execute).not.toHaveBeenCalled();
    expect(llmCloud.toolOutcomes[0]).toMatchObject({ name: 'fs_write', ok: false });
    expect(llmCloud.toolOutcomes[0]?.output).toContain('cancel');
    expect(responded).toEqual([]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
    expect(roles()).toEqual(['user']);
  });

  it('la herramienta que ya corre termina y queda anotada; después no empieza ninguna más', async () => {
    const running = deferred();
    const toolGate = deferred();
    const execute = vi.fn(async () => {
      running.resolve();
      await toolGate.promise;
      return { ok: true, output: 'contenido' };
    });
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [
        { name: 'fs_read', args: { path: 'a.txt' } },
        { name: 'fs_read', args: { path: 'b.txt' } },
      ],
    });
    const { bus, memory, responded, approvalRequests, ended, cancel } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([fakeTool({ execute })]),
    });

    const turn = bus.emit('user:message', { text: 'lee los dos', userId: 'u1' });
    await running.promise;
    await cancel();
    toolGate.resolve();
    await turn;

    expect(execute).toHaveBeenCalledOnce();
    expect(llmCloud.toolOutcomes.map((outcome) => outcome.ok)).toEqual([true, false]);
    expect(approvalRequests).toEqual([]);
    const actions = memory.saved.filter((entry) => entry.role === 'tool');
    expect(actions).toHaveLength(1);
    expect(actions[0]?.text).toContain('a.txt');
    expect(responded).toEqual([]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
  });
});

describe('turn:cancel — con el texto ya entregado', () => {
  it.each([
    { late: 'llega', fails: false },
    { late: 'falla', fails: true },
  ])('el texto se queda, guardado, y la voz no sale aunque después $late', async ({ fails }) => {
    const synthesizing = deferred();
    const ttsGate = deferred();
    const tts: ITTSModule = {
      id: 'tts:slow',
      synthesize: async () => {
        synthesizing.resolve();
        await ttsGate.promise;
        if (fails) throw new Error('la voz falló tarde');
        return { audio: Buffer.from([1]), mimeType: 'audio/mpeg' };
      },
    };
    const { bus, responded, ended, audios, audioEnded, measured, cancel, roles } = setup(
      { tts },
      new AudioCache(),
    );

    const turn = bus.emit('user:message', { text: 'hola', userId: 'u1' });
    await synthesizing.promise;
    await cancel();
    // El turno no espera a la síntesis, que sigue colgada cuando acaba.
    await turn;

    expect(responded).toHaveLength(1);
    expect(roles()).toEqual(['user', 'assistant']);
    expect(audios).toEqual([]);
    // Sin audio, el cliente sale de «hablando» con este aviso.
    expect(audioEnded).toEqual([{ userId: 'u1' }]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
    // Un turno cancelado no anota sus tiempos.
    expect(measured).toEqual([]);

    // La voz que llega tarde se tira; si falla tarde, tampoco pasa nada más.
    ttsGate.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(audios).toEqual([]);
    expect(audioEnded).toHaveLength(1);
  });

  it('si la voz falla con el turno ya cancelado, cuenta como callada', async () => {
    const bus = new EventBus<EventMap>({ logger: makeLogger() });
    const audioEnded: EventMap['tts:audio-ended'][] = [];
    bus.on('tts:audio-ended', (p) => {
      audioEnded.push(p);
    });
    const cancel = new AbortController();
    // Guardar el audio falla justo cuando llega la cancelación.
    const cache = new AudioCache();
    vi.spyOn(cache, 'put').mockImplementation(() => {
      cancel.abort();
      throw new Error('sin sitio');
    });

    const muted = await dispatchTTS(
      bus,
      quickTts,
      cache,
      'hola',
      'neutral',
      'u1',
      't1',
      0,
      makeLogger(),
      undefined,
      cancel.signal,
    );

    expect(muted).toBe(true);
    await vi.waitFor(() => {
      expect(audioEnded).toEqual([{ userId: 'u1' }]);
    });
  });
});

describe('turn:cancel — mientras el turno avisa de un fallo', () => {
  const broken = (): Promise<void> => Promise.reject(new Error('modelo caído'));

  it('cancelado al avisar del fallo de la nube, no se llama al modelo local', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', { hold: broken });
    const llmLocal = makeFakeLLM('llm:local-fake');
    const { bus, responded, failed, ended, cancel } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      llmLocal,
    });
    // La cancelación llega mientras el aviso del fallo sale por el bus.
    bus.on('llm:failed', () => cancel());

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect(failed).toMatchObject([{ tier: 'cloud' }]);
    expect(llmLocal.requests).toEqual([]);
    expect(responded).toEqual([]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
  });

  it('cancelado al avisar del fallo del modelo local, no dice la frase de error', async () => {
    const llmLocal = makeFakeLLM('llm:local-fake', { hold: broken });
    const { bus, responded, failed, ended, cancel } = setup({ llmLocal });
    bus.on('llm:failed', () => cancel());

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect(failed).toMatchObject([{ tier: 'local' }]);
    expect(responded).toEqual([]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
  });

  it('cancelado con la frase de error ya entregada, su voz no sale y acaba como cancelado', async () => {
    const llmLocal = makeFakeLLM('llm:local-fake', { hold: broken });
    const synthesize = vi.fn<ITTSModule['synthesize']>(() =>
      Promise.resolve({ audio: Buffer.from([1]), mimeType: 'audio/mpeg' }),
    );
    const { bus, responded, ended, audios, audioEnded, measured, cancel } = setup(
      { llmLocal, tts: { id: 'tts:spy', synthesize } },
      new AudioCache(),
    );
    bus.on('llm:responded', () => cancel());

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect(responded).toMatchObject([{ fallback: true }]);
    // Ni siquiera se empieza a sintetizar.
    expect(synthesize).not.toHaveBeenCalled();
    expect(audios).toEqual([]);
    expect(audioEnded).toEqual([{ userId: 'u1' }]);
    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
    expect(measured).toEqual([]);
  });
});

describe('turn:cancel — cuando no hay nada que cancelar', () => {
  it('con un turno que ya acabó, o con un id que no existe, no pasa nada', async () => {
    const { bus, responded, ended, cancel } = setup({});

    await bus.emit('user:message', { text: 'uno', userId: 'u1' });
    await cancel(0);
    await bus.emit('turn:cancel', { turnId: 'no-existe', userId: 'u1' });
    await bus.emit('user:message', { text: 'dos', userId: 'u1' });

    expect(responded).toHaveLength(2);
    expect(ended.map((p) => p.outcome)).toEqual(['replied', 'replied']);
  });
});

describe('dispatchTTS — la señal llega a quien sintetiza', () => {
  it('la voz recibe la señal que la calla, para dejar de sintetizar', async () => {
    const bus = new EventBus<EventMap>({ logger: makeLogger() });
    const cancel = new AbortController();
    const synthesize = vi.fn<ITTSModule['synthesize']>(() =>
      Promise.resolve({ audio: Buffer.from([1]), mimeType: 'audio/mpeg' }),
    );

    await dispatchTTS(
      bus,
      { id: 'tts:spy', synthesize },
      new AudioCache(),
      'hola',
      'neutral',
      'u1',
      't1',
      0,
      makeLogger(),
      undefined,
      cancel.signal,
    );

    expect(synthesize.mock.calls[0]?.[0].signal).toBe(cancel.signal);
  });
});
