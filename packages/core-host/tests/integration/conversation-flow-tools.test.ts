/**
 * Red de tests del turno (P-30): la rama de herramientas del pipeline y dos
 * turnos seguidos, que desde IN-1 pasan por la cola (ADR 0036 §1).
 *
 * `tool-loop.test.ts` y `approval-gate.test.ts` prueban cada pieza suelta.
 * Aquí se prueba que `wireConversationFlow` las cablea: cuándo ofrece
 * herramientas al modelo, que el permiso va y vuelve por el bus, que lo hecho
 * queda en la memoria y qué pasa si el bucle falla (ADR 0022 §4 a §6).
 *
 * Sin esperas fijas: los turnos se dejan en vuelo con promesas que el test
 * resuelve a mano, y `vi.waitFor` solo sondea hasta que se cumple algo.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '@proyecto-shiro/core';
import type { EventMap, LoadedModules } from '@proyecto-shiro/core';
import { wireConversationFlow } from '../../src/pipeline/conversation-flow.js';
import { createTurnQueue, type TurnQueue } from '../../src/pipeline/turn-queue.js';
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

const firstTurnMoment =
  'Datos del momento (tenlos en cuenta; no los menciones si no vienen a cuento):\n' +
  '- Ahora: viernes, 4 de diciembre de 2026, 00:12.';

function setup(overrides: Partial<LoadedModules>) {
  const bus = new EventBus<EventMap>({ logger: makeLogger() });
  const memory = makeFakeMemory();
  const modules = makeModules({ memory, ...overrides });
  const responded: EventMap['llm:responded'][] = [];
  const failed: EventMap['llm:failed'][] = [];
  const measured: EventMap['turn:measured'][] = [];
  const approvalRequests: EventMap['tool:requires-approval'][] = [];
  bus.on('llm:responded', (p) => {
    responded.push(p);
  });
  bus.on('llm:failed', (p) => {
    failed.push(p);
  });
  bus.on('turn:measured', (p) => {
    measured.push(p);
  });
  bus.on('tool:requires-approval', (p) => {
    approvalRequests.push(p);
  });
  const accepted: EventMap['turn:accepted'][] = [];
  const ended: EventMap['turn:ended'][] = [];
  bus.on('turn:accepted', (p) => {
    accepted.push(p);
  });
  bus.on('turn:ended', (p) => {
    ended.push(p);
  });
  disposers.push(
    wireConversationFlow({
      bus,
      modules,
      systemPrompt: 'Eres Shiro.',
      logger: makeLogger(),
      simulationSpeed: 0,
      now: () => new Date(2026, 11, 4, 0, 12),
    }),
  );
  return { bus, memory, responded, failed, measured, approvalRequests, accepted, ended };
}

/** El cliente contesta a cada petición de permiso con `approved`. */
function answerApprovals(bus: EventBus<EventMap>, approved: boolean): void {
  bus.on('tool:requires-approval', (p) => {
    void bus.emit('tool:approval', { requestId: p.requestId, approved, userId: p.userId });
  });
}

const writeTool = (execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }))) =>
  fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute });

describe('wireConversationFlow — rama de herramientas', () => {
  it('con la nube, herramientas y un modelo que sabe usarlas, el turno pasa por generateWithTools', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [],
      response: { text: 'hecho', emotion: 'neutral' },
    });
    const { bus, memory, responded } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([fakeTool(), writeTool()]),
    });

    await bus.emit('user:message', { text: 'lee a.txt', userId: 'u1' });

    expect(llmCloud.requests).toHaveLength(0);
    expect(llmCloud.toolRequests).toHaveLength(1);
    expect(llmCloud.toolRequests[0]?.request).toMatchObject({
      text: 'lee a.txt',
      systemPrompt: 'Eres Shiro.',
      userId: 'u1',
    });
    expect(llmCloud.toolRequests[0]?.tools.map((tool) => tool.name)).toEqual([
      'fs_read',
      'fs_write',
    ]);
    expect(responded).toHaveLength(1);
    expect(responded[0]).toMatchObject({ text: 'hecho', tier: 'cloud' });
    const metadata = memory.saved.find((entry) => entry.role === 'assistant')?.metadata;
    expect(metadata).toMatchObject({ emotion: 'neutral', tier: 'cloud' });
    expect(metadata).not.toHaveProperty('unreviewable');
  });

  it('una herramienta automática se ejecuta sin pedir permiso y su resultado vuelve al modelo', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'hola' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_read', args: { path: 'a.txt' } }],
    });
    const { bus, memory, approvalRequests } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([fakeTool({ execute })]),
    });

    await bus.emit('user:message', { text: 'lee a.txt', userId: 'u1' });

    expect(execute).toHaveBeenCalledWith(
      { path: 'a.txt' },
      expect.objectContaining({ userId: 'u1' }),
    );
    expect(approvalRequests).toHaveLength(0);
    expect(llmCloud.toolOutcomes).toEqual([{ name: 'fs_read', ok: true, output: 'hola' }]);
    expect(memory.saved.find((entry) => entry.role === 'assistant')?.metadata).toMatchObject({
      unreviewable: true,
    });
  });

  it('una herramienta que pide permiso deja el turno parado hasta que el cliente contesta', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_write', args: { path: 'a.txt', content: 'x' } }],
      response: { text: 'ya está', emotion: 'neutral' },
    });
    const { bus, responded, approvalRequests } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([writeTool(execute)]),
    });

    const turn = bus.emit('user:message', { text: 'escribe a.txt', userId: 'u1' });
    await vi.waitFor(() => {
      expect(approvalRequests).toHaveLength(1);
    });

    // Nadie ha contestado todavía: ni se ejecuta ni hay respuesta.
    expect(execute).not.toHaveBeenCalled();
    expect(responded).toHaveLength(0);
    expect(approvalRequests[0]).toMatchObject({
      toolId: 'fs:write',
      toolName: 'fs_write',
      userId: 'u1',
    });
    expect(approvalRequests[0]?.argsPreview).toContain('a.txt');

    const requestId = approvalRequests[0]?.requestId ?? '';
    await bus.emit('tool:approval', { requestId, approved: true, userId: 'u1' });
    await turn;

    expect(execute).toHaveBeenCalledOnce();
    expect(llmCloud.toolOutcomes).toEqual([{ name: 'fs_write', ok: true, output: 'escrito' }]);
    expect(responded.map((p) => p.text)).toEqual(['ya está']);
  });

  it('si el cliente no aprueba, la herramienta no se ejecuta y el modelo se entera', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_write', args: { path: 'a.txt', content: 'x' } }],
      response: { text: 'vale, no lo toco', emotion: 'neutral' },
    });
    const { bus, responded } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([writeTool(execute)]),
    });
    answerApprovals(bus, false);

    await bus.emit('user:message', { text: 'escribe a.txt', userId: 'u1' });

    expect(execute).not.toHaveBeenCalled();
    expect(llmCloud.toolOutcomes).toHaveLength(1);
    expect(llmCloud.toolOutcomes[0]).toMatchObject({ name: 'fs_write', ok: false });
    expect(llmCloud.toolOutcomes[0]?.output).toMatch(/no aprobó/);
    // El turno sigue: el modelo contesta con lo que haya decidido.
    expect(responded.map((p) => p.text)).toEqual(['vale, no lo toco']);
  });

  it('cada acción queda en la memoria como turno de herramienta, aprobada o no', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [
        { name: 'fs_read', args: { path: 'a.txt' } },
        { name: 'fs_write', args: { path: 'a.txt', content: 'x' } },
      ],
    });
    const { bus, memory } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([fakeTool(), writeTool()]),
    });
    answerApprovals(bus, false);

    await bus.emit('user:message', { text: 'lee y escribe', userId: 'u1' });

    const toolTurns = memory.saved.filter((entry) => entry.role === 'tool');
    expect(toolTurns.map((entry) => entry.metadata)).toMatchObject([
      { kind: 'tool', toolId: 'fs:read', approved: null, result: { ok: true } },
      { kind: 'tool', toolId: 'fs:write', approved: false, result: { ok: false } },
    ]);
    expect(toolTurns.every((entry) => entry.userId === 'u1')).toBe(true);
    // Y el turno entero: lo que dijo el dueño, las dos acciones y la respuesta.
    expect(memory.saved.map((entry) => entry.role)).toEqual(['user', 'tool', 'tool', 'assistant']);
  });

  it('cada acción se anuncia al acabar, con el id de su turno y sin su contenido', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [
        { name: 'fs_read', args: { path: 'a.txt' } },
        { name: 'fs_write', args: { path: 'b.txt', content: 'secreto' } },
      ],
    });
    const { bus, accepted } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([fakeTool(), writeTool()]),
    });
    answerApprovals(bus, true);
    const log: unknown[] = [];
    bus.on('tool:reported', (p) => {
      log.push(p);
    });
    bus.on('llm:responded', () => {
      log.push('respuesta');
    });

    await bus.emit('user:message', { text: 'lee y escribe', userId: 'u1' });

    const turn = { turnId: accepted[0]?.turnId, userId: 'u1' };
    expect(log).toEqual([
      { ...turn, toolId: 'fs:read', subject: 'a.txt', ok: true, approved: null },
      { ...turn, toolId: 'fs:write', subject: 'b.txt', ok: true, approved: true },
      'respuesta',
    ]);
  });

  it('si el turno se cancela con una acción en marcha, la acción queda en la memoria y no se anuncia', async () => {
    const running = deferred();
    const gate = deferred();
    const execute = vi.fn(async () => {
      running.resolve();
      await gate.promise;
      return { ok: true, output: 'hecho' };
    });
    const { bus, memory, accepted, ended } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud: makeFakeLLM('llm:cloud-fake', {
        toolScript: [{ name: 'fs_read', args: { path: 'a.txt' } }],
      }),
      tools: registryWith([fakeTool({ execute })]),
    });
    const reported = vi.fn();
    bus.on('tool:reported', reported);

    const turn = bus.emit('user:message', { text: 'lee', userId: 'u1' });
    await running.promise;
    await bus.emit('turn:cancel', { turnId: accepted[0]?.turnId ?? '', userId: 'u1' });
    gate.resolve();
    await turn;

    expect(ended).toMatchObject([{ outcome: 'cancelled' }]);
    expect(memory.saved.map((entry) => entry.role)).toEqual(['user', 'tool']);
    expect(reported).not.toHaveBeenCalled();
  });

  it('una herramienta que no existe o que falla no rompe el turno', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [
        { name: 'no_existe', args: {} },
        { name: 'fs_read', args: { path: 'a.txt' } },
      ],
      response: { text: 'no pude', emotion: 'neutral' },
    });
    const { bus, responded, failed } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([
        fakeTool({
          execute: () => Promise.resolve({ ok: false, output: '', error: 'sin permiso' }),
        }),
      ]),
    });

    await bus.emit('user:message', { text: 'lee a.txt', userId: 'u1' });

    expect(llmCloud.toolOutcomes).toEqual([
      { name: 'no_existe', ok: false, output: 'tool desconocida: no_existe' },
      { name: 'fs_read', ok: false, output: 'sin permiso' },
    ]);
    expect(failed).toHaveLength(0);
    expect(responded.map((p) => p.text)).toEqual(['no pude']);
  });

  it('un turno del modelo local va sin herramientas, aunque los dos modelos supieran usarlas', async () => {
    const llmLocal = makeFakeLLM('llm:local-fake', { toolScript: [] });
    const llmCloud = makeFakeLLM('llm:cloud-fake', { toolScript: [] });
    const { bus, responded } = setup({
      router: makeFakeRouter('local'),
      llmLocal,
      llmCloud,
      tools: registryWith([fakeTool()]),
    });

    await bus.emit('user:message', { text: 'lee a.txt', userId: 'u1' });

    expect(llmLocal.toolRequests).toHaveLength(0);
    expect(llmLocal.requests).toHaveLength(1);
    // Ni se desvía a la nube para poder usarlas.
    expect(llmCloud.toolRequests).toHaveLength(0);
    expect(llmCloud.requests).toHaveLength(0);
    expect(responded[0]).toMatchObject({ tier: 'local' });
  });

  it('sin herramientas registradas, la nube responde sin el bucle', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', { toolScript: [] });
    const { bus } = setup({ router: makeFakeRouter('cloud'), llmCloud });

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect(llmCloud.toolRequests).toHaveLength(0);
    expect(llmCloud.requests).toHaveLength(1);
  });

  it('un modelo de nube que no sabe usar herramientas responde con generate', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake');
    const { bus, responded } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([fakeTool()]),
    });

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect(llmCloud.requests).toHaveLength(1);
    expect(responded[0]).toMatchObject({ text: 'llm:cloud-fake responde', tier: 'cloud' });
  });

  it('si el bucle de herramientas falla, se avisa y responde el modelo local, sin herramientas', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_read', args: { path: 'a.txt' } }],
      toolsError: new Error('el bucle se rompió'),
    });
    const llmLocal = makeFakeLLM('llm:local-fake', {
      toolScript: [],
      response: { text: 'respondo yo', emotion: 'neutral' },
    });
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'hola' }));
    const { bus, responded, failed } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      llmLocal,
      tools: registryWith([fakeTool({ execute })]),
    });

    await bus.emit('user:message', { text: 'lee a.txt', userId: 'u1' });

    expect(failed).toEqual([
      { reason: 'unknown', tier: 'cloud', userId: 'u1', turnId: expect.any(String) as string },
    ]);
    expect(execute).not.toHaveBeenCalled();
    expect(llmLocal.toolRequests).toHaveLength(0);
    expect(llmLocal.requests).toHaveLength(1);
    expect(responded).toHaveLength(1);
    expect(responded[0]).toMatchObject({ text: 'respondo yo', tier: 'local' });
  });

  // Lo que pasa hoy, no lo que debería: el modelo local contesta sin saber lo
  // que ya se hizo. P-32 quita el paso a local cuando hubo efectos.
  it('si el bucle falla después de ejecutar una acción, la acción queda hecha y guardada, y responde el local', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_write', args: { path: 'a.txt', content: 'x' } }],
      failAfterTools: new Error('la segunda vuelta falló'),
    });
    const llmLocal = makeFakeLLM('llm:local-fake', {
      response: { text: 'respondo yo', emotion: 'neutral' },
    });
    const { bus, memory, responded, failed } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      llmLocal,
      tools: registryWith([writeTool(execute)]),
    });
    answerApprovals(bus, true);

    await bus.emit('user:message', { text: 'escribe a.txt', userId: 'u1' });

    expect(execute).toHaveBeenCalledOnce();
    expect(memory.saved.map((entry) => entry.role)).toEqual(['user', 'tool', 'assistant']);
    expect(failed).toEqual([
      { reason: 'unknown', tier: 'cloud', userId: 'u1', turnId: expect.any(String) as string },
    ]);
    expect(responded.map((p) => p.text)).toEqual(['respondo yo']);
    expect(responded[0]).toMatchObject({ tier: 'local' });
  });

  it('una respuesta sin texto del bucle cuenta como fallo de la nube y responde el modelo local', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [],
      response: { text: '  ', emotion: 'neutral' },
    });
    const llmLocal = makeFakeLLM('llm:local-fake', {
      response: { text: 'respondo yo', emotion: 'neutral' },
    });
    const { bus, memory, responded, failed } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      llmLocal,
      tools: registryWith([fakeTool()]),
    });

    await bus.emit('user:message', { text: 'lee a.txt', userId: 'u1' });

    expect(failed).toEqual([
      { reason: 'empty', tier: 'cloud', userId: 'u1', turnId: expect.any(String) as string },
    ]);
    expect(responded.map((p) => p.text)).toEqual(['respondo yo']);
    // Lo vacío no se guarda: solo el mensaje del dueño y la respuesta del local.
    expect(memory.saved.map((entry) => entry.text)).toEqual(['lee a.txt', 'respondo yo']);
  });

  it('lo que Shiro hizo con una herramienta entra en el contexto del turno siguiente', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_read', args: { path: 'a.txt' } }],
    });
    const { bus } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([fakeTool()]),
    });

    await bus.emit('user:message', { text: 'lee a.txt', userId: 'u1' });
    await bus.emit('user:message', { text: '¿qué decía?', userId: 'u1' });

    expect(llmCloud.toolRequests).toHaveLength(2);
    expect(llmCloud.toolRequests[0]?.request.context).toBe(firstTurnMoment);
    const context = llmCloud.toolRequests[1]?.request.context ?? '';
    expect(context).toContain('Usuario: lee a.txt');
    expect(context).toContain('Acción de Shiro: Ejecuté fs:read');
    expect(context).not.toContain('¿qué decía?');
  });

  it('si llega otro mensaje del dueño mientras se espera un permiso, se da por rechazado y la cola sigue', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_write', args: { path: 'a.txt', content: 'x' } }],
    });
    const { bus, memory, responded, approvalRequests } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([writeTool(execute)]),
    });

    const first = bus.emit('user:message', { text: 'uno', userId: 'u1' });
    await vi.waitFor(() => {
      expect(approvalRequests).toHaveLength(1);
    });
    const second = bus.emit('user:message', { text: 'dos', userId: 'u1' });
    await first;

    // Nadie contestó al permiso: lo retiró el mensaje nuevo, y no se escribió nada.
    expect(execute).not.toHaveBeenCalled();
    expect(llmCloud.toolOutcomes[0]).toMatchObject({ name: 'fs_write', ok: false });
    expect(llmCloud.toolOutcomes[0]?.output).toContain('otro mensaje');
    const action = memory.saved.find((entry) => entry.role === 'tool');
    expect(action?.metadata).toMatchObject({ approved: false });
    expect(action?.text).toContain('otro mensaje');

    // El segundo turno pide su permiso como siempre, y con él sí se escribe.
    await vi.waitFor(() => {
      expect(approvalRequests).toHaveLength(2);
    });
    const requestId = approvalRequests[1]?.requestId ?? '';
    await bus.emit('tool:approval', { requestId, approved: true, userId: 'u1' });
    await second;
    expect(execute).toHaveBeenCalledOnce();
    expect(responded).toHaveLength(2);
  });

  it('un turno que empieza con otro mensaje del dueño esperando no llega a pedir permiso', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_write', args: { path: 'a.txt', content: 'x' } }],
    });
    const { bus, memory, responded, approvalRequests } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([writeTool(execute)]),
    });
    answerApprovals(bus, true);

    await Promise.all(
      ['uno', 'dos', 'tres'].map((text) => bus.emit('user:message', { text, userId: 'u1' })),
    );

    // Solo el último, que no tiene a nadie detrás, llega a preguntar.
    expect(approvalRequests).toHaveLength(1);
    expect(execute).toHaveBeenCalledOnce();
    expect(responded).toHaveLength(3);
    // A los dos primeros no se les preguntó: lo que queda en la memoria no
    // puede decir que se pidió permiso.
    const notes = memory.saved.filter((entry) => entry.role === 'tool').map((entry) => entry.text);
    expect(notes.filter((text) => text.includes('otro mensaje'))).toHaveLength(2);
    expect(notes.join('\n')).not.toContain('Pedí permiso');
  });
});

describe('wireConversationFlow — dos turnos seguidos', () => {
  const echo = { response: (request: { text: string }) => ({ text: `eco: ${request.text}` }) };

  it('cada mensaje recibe su respuesta, con su propio id de turno', async () => {
    const { bus, memory, responded, measured } = setup({
      llmLocal: makeFakeLLM('llm:local-fake', echo),
    });

    await Promise.all([
      bus.emit('user:message', { text: 'uno', userId: 'u1' }),
      bus.emit('user:message', { text: 'dos', userId: 'u1' }),
    ]);

    expect(responded.map((p) => p.text).sort()).toEqual(['eco: dos', 'eco: uno']);
    const turnIds = responded.map((p) => p.turnId);
    expect(new Set(turnIds).size).toBe(2);
    // El primero quedó atrás al llegar el segundo: sin voz, no mide el tiempo
    // hasta la voz (ADR 0036 §1).
    expect(measured.map((p) => p.turnId)).toEqual([turnIds[1]]);
    // El id del turno es el del mensaje del dueño que lo abrió.
    for (const reply of responded) {
      const opener = memory.saved.find((entry) => entry.id === reply.turnId);
      expect(opener).toMatchObject({ role: 'user', text: reply.text.replace('eco: ', '') });
    }
    expect(memory.saved.filter((entry) => entry.role === 'assistant')).toHaveLength(2);
  });

  it('hay cola: el segundo turno no empieza hasta que acaba el primero, y ve su respuesta', async () => {
    const gate = deferred();
    const llmLocal = makeFakeLLM('llm:local-fake', {
      ...echo,
      hold: (request) => (request.text === 'uno' ? gate.promise : Promise.resolve()),
    });
    const { bus, memory, responded, accepted } = setup({ llmLocal });

    const first = bus.emit('user:message', { text: 'uno', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmLocal.requests).toHaveLength(1);
    });
    const second = bus.emit('user:message', { text: 'dos', userId: 'u1' });
    await vi.waitFor(() => {
      expect(accepted).toHaveLength(2);
    });
    await new Promise((resolve) => setImmediate(resolve));

    // El segundo está aceptado, pero ni ha llegado al modelo ni está guardado.
    expect(llmLocal.requests).toHaveLength(1);
    expect(memory.saved.map((entry) => entry.text)).toEqual(['uno']);

    gate.resolve();
    await Promise.all([first, second]);
    expect(responded.map((p) => p.text)).toEqual(['eco: uno', 'eco: dos']);
    // El primero no vio al segundo, y el segundo sí vio la respuesta del primero.
    expect(llmLocal.requests[0]?.context).toBe(firstTurnMoment);
    expect(llmLocal.requests[1]?.context).toContain('Shiro: eco: uno');
    expect(memory.saved.map((entry) => entry.text)).toEqual(['uno', 'eco: uno', 'dos', 'eco: dos']);
  });

  it('cada turno se anuncia al aceptarse y al acabar, con el id que puso el cliente', async () => {
    const { bus, responded, accepted, ended } = setup({});
    await bus.emit('user:message', { text: 'hola', userId: 'u1', messageId: 'm-1' });

    const turnId = responded[0]?.turnId;
    expect(turnId).toBeTruthy();
    expect(accepted).toEqual([
      { turnId, origin: 'user', scope: 'private', userId: 'u1', messageId: 'm-1' },
    ]);
    expect(ended).toEqual([{ turnId, origin: 'user', outcome: 'replied', userId: 'u1' }]);
  });

  it.each([7, null, '', 'x'.repeat(200)])(
    'un id de mensaje que no es un texto corto no se devuelve (%#)',
    async (messageId) => {
      const { bus, accepted } = setup({});
      const payload = {
        text: 'hola',
        userId: 'u1',
        messageId,
      } as unknown as EventMap['user:message'];
      await bus.emit('user:message', payload);

      expect(accepted).toHaveLength(1);
      expect(accepted[0]).not.toHaveProperty('messageId');
    },
  );

  it('al cerrar, el mensaje que esperaba en la cola no se queda colgado ni llega al modelo', async () => {
    const gate = deferred();
    const llmLocal = makeFakeLLM('llm:local-fake', { hold: () => gate.promise });
    const { bus, memory } = setup({ llmLocal });

    const first = bus.emit('user:message', { text: 'uno', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmLocal.requests).toHaveLength(1);
    });
    const second = bus.emit('user:message', { text: 'dos', userId: 'u1' });
    for (const dispose of disposers.splice(0)) dispose();

    // Su manejador termina aunque el turno anterior siga en marcha.
    await second;
    expect(llmLocal.requests).toHaveLength(1);
    expect(memory.saved.map((entry) => entry.text)).toEqual(['uno']);

    gate.resolve();
    await first;
  });

  it('un turno en el que falla el modelo se anuncia como fallido y sin respuesta', async () => {
    const llmLocal = makeFakeLLM('llm:local-fake', {
      response: () => {
        throw new Error('boom');
      },
    });
    const { bus, responded, ended } = setup({ llmLocal });
    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    expect(responded).toEqual([]);
    expect(ended.map((p) => p.outcome)).toEqual(['failed']);
  });
});

describe('wireConversationFlow — los eventos de un turno llevan su id y su origen', () => {
  const broken = (id: string) =>
    makeFakeLLM(id, {
      response: () => {
        throw new Error('caído');
      },
    });

  it('lo que el turno emite lleva su turnId, y la respuesta y los tiempos, su origen', async () => {
    const { bus, accepted, responded, measured } = setup({});
    const routed: EventMap['router:routed'][] = [];
    bus.on('router:routed', (p) => {
      routed.push(p);
    });

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    const turnId = accepted[0]?.turnId;
    expect(turnId).toEqual(expect.any(String));
    expect(routed).toEqual([{ tier: 'local', userId: 'u1', turnId }]);
    expect(responded[0]).toMatchObject({ turnId, origin: 'user', tier: 'local' });
    expect(responded[0]).not.toHaveProperty('fallback');
    expect(measured[0]).toMatchObject({ turnId, origin: 'user', tier: 'local' });
  });

  it('si fallan los dos modelos, los fallos y los tiempos llevan el turnId, sin modelo', async () => {
    const { bus, accepted, responded, failed, measured } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud: broken('llm:cloud-fake'),
      llmLocal: broken('llm:local-fake'),
    });

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    const turnId = accepted[0]?.turnId;
    expect(failed.map((p) => p.turnId)).toEqual([turnId, turnId]);
    expect(responded).toEqual([]);
    expect(measured[0]).toMatchObject({ turnId, origin: 'user' });
    expect(measured[0]).not.toHaveProperty('tier');
  });

  it('un turno que cae de la nube al local lleva el mismo turnId en todo lo que emite', async () => {
    const { bus, accepted, responded, failed } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud: broken('llm:cloud-fake'),
    });
    const routed: EventMap['router:routed'][] = [];
    bus.on('router:routed', (p) => {
      routed.push(p);
    });

    await bus.emit('user:message', { text: 'hola', userId: 'u1' });

    const turnId = accepted[0]?.turnId;
    expect(routed.length).toBeGreaterThan(0);
    expect(routed.map((p) => p.turnId)).toEqual(routed.map(() => turnId));
    expect(failed).toEqual([{ reason: 'unknown', tier: 'cloud', userId: 'u1', turnId }]);
    expect(responded).toHaveLength(1);
    expect(responded[0]).toMatchObject({ turnId, origin: 'user', tier: 'local' });
    expect(responded[0]).not.toHaveProperty('fallback');
  });

  it('la petición de permiso lleva el turnId de su turno', async () => {
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_write', args: { path: 'a.txt', content: 'x' } }],
    });
    const { bus, accepted, approvalRequests } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([writeTool()]),
    });
    answerApprovals(bus, false);

    await bus.emit('user:message', { text: 'escribe a.txt', userId: 'u1' });

    expect(approvalRequests).toHaveLength(1);
    expect(approvalRequests[0]?.turnId).toBe(accepted[0]?.turnId);
  });
});

describe('wireConversationFlow — cola compartida', () => {
  const wire = (bus: EventBus<EventMap>, modules: LoadedModules, turns: TurnQueue) =>
    wireConversationFlow({
      bus,
      modules,
      systemPrompt: 'Eres Shiro.',
      logger: makeLogger(),
      simulationSpeed: 0,
      turns,
    });

  it('con la cola del servidor, un turno del sistema espera al del dueño que está en marcha', async () => {
    const bus = new EventBus<EventMap>({ logger: makeLogger() });
    const turns = createTurnQueue({ bus, logger: makeLogger() });
    const gate = deferred();
    const llmLocal = makeFakeLLM('llm:local-fake', { hold: () => gate.promise });
    const log: string[] = [];
    bus.on('turn:ended', (p) => {
      log.push(`ended ${p.origin}`);
    });
    disposers.push(wire(bus, makeModules({ llmLocal }), turns), () => {
      turns.dispose();
    });

    const owner = bus.emit('user:message', { text: 'hola', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmLocal.requests).toHaveLength(1);
    });
    const system = turns.enqueue({
      turnId: 'aviso',
      origin: 'system',
      userId: 'u1',
      run: () => {
        log.push('run system');
        return Promise.resolve('replied');
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(log).toEqual([]);

    gate.resolve();
    await Promise.all([owner, system]);

    expect(log).toEqual(['ended user', 'run system', 'ended system']);
  });

  it('al cerrarse no cierra una cola que no es suya', async () => {
    const bus = new EventBus<EventMap>({ logger: makeLogger() });
    const turns = createTurnQueue({ bus, logger: makeLogger() });
    const ran: string[] = [];

    wire(bus, makeModules({}), turns)();
    const outcome = await turns.enqueue({
      turnId: 'aviso',
      origin: 'system',
      userId: 'u1',
      run: () => {
        ran.push('aviso');
        return Promise.resolve('replied');
      },
    });

    expect(ran).toEqual(['aviso']);
    expect(outcome).toBe('replied');
    turns.dispose();
  });
});
