/**
 * Red de tests del turno (P-30): la rama de herramientas del pipeline y dos
 * turnos seguidos.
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
import {
  deferred,
  fakeTool,
  makeFakeLLM,
  makeFakeMemory,
  makeFakeRouter,
  makeLogger,
  makeModules,
  registryWith,
  type Deferred,
} from '../helpers/pipeline-fakes.js';

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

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
  disposers.push(
    wireConversationFlow({
      bus,
      modules,
      systemPrompt: 'Eres Shiro.',
      logger: makeLogger(),
      simulationSpeed: 0,
    }),
  );
  return { bus, memory, responded, failed, measured, approvalRequests };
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
    const { bus, responded } = setup({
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
  });

  it('una herramienta automática se ejecuta sin pedir permiso y su resultado vuelve al modelo', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'hola' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_read', args: { path: 'a.txt' } }],
    });
    const { bus, approvalRequests } = setup({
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

    expect(failed).toEqual([{ reason: 'unknown', tier: 'cloud', userId: 'u1' }]);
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
    expect(failed).toEqual([{ reason: 'unknown', tier: 'cloud', userId: 'u1' }]);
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

    expect(failed).toEqual([{ reason: 'empty', tier: 'cloud', userId: 'u1' }]);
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
    expect(llmCloud.toolRequests[0]?.request.context).toBeUndefined();
    const context = llmCloud.toolRequests[1]?.request.context ?? '';
    expect(context).toContain('Usuario: lee a.txt');
    expect(context).toContain('Acción de Shiro: Ejecuté fs:read');
    expect(context).not.toContain('¿qué decía?');
  });

  it('dos turnos que piden permiso a la vez no se pisan: aprobar uno no suelta el otro', async () => {
    const execute = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }));
    const llmCloud = makeFakeLLM('llm:cloud-fake', {
      toolScript: [{ name: 'fs_write', args: { path: 'a.txt', content: 'x' } }],
    });
    const { bus, responded, approvalRequests } = setup({
      router: makeFakeRouter('cloud'),
      llmCloud,
      tools: registryWith([writeTool(execute)]),
    });

    const turns = Promise.all([
      bus.emit('user:message', { text: 'uno', userId: 'u1' }),
      bus.emit('user:message', { text: 'dos', userId: 'u1' }),
    ]);
    await vi.waitFor(() => {
      expect(approvalRequests).toHaveLength(2);
    });
    const [first, second] = approvalRequests.map((request) => request.requestId);
    expect(first).not.toBe(second);

    await bus.emit('tool:approval', { requestId: second ?? '', approved: true, userId: 'u1' });
    await vi.waitFor(() => {
      expect(responded).toHaveLength(1);
    });
    // Solo se ejecutó la aprobada; el otro turno sigue esperando.
    expect(execute).toHaveBeenCalledOnce();

    await bus.emit('tool:approval', { requestId: first ?? '', approved: false, userId: 'u1' });
    await turns;
    expect(execute).toHaveBeenCalledOnce();
    expect(responded).toHaveLength(2);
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
    expect(measured.map((p) => p.turnId).sort()).toEqual([...turnIds].sort());
    // El id del turno es el del mensaje del dueño que lo abrió.
    for (const reply of responded) {
      const opener = memory.saved.find((entry) => entry.id === reply.turnId);
      expect(opener).toMatchObject({ role: 'user', text: reply.text.replace('eco: ', '') });
    }
    expect(memory.saved.filter((entry) => entry.role === 'assistant')).toHaveLength(2);
  });

  // Red de seguridad, no un deseo: es lo que hace el código de hoy (R-061).
  // IN-1 pone la cola de turnos y este test cambia con ella.
  it('hoy no hay cola: el segundo turno llega al modelo antes de que acabe el primero', async () => {
    const gates = new Map<string, Deferred>();
    const gateFor = (text: string): Deferred => {
      const gate = gates.get(text) ?? deferred();
      gates.set(text, gate);
      return gate;
    };
    const llmLocal = makeFakeLLM('llm:local-fake', {
      ...echo,
      hold: (request) => gateFor(request.text).promise,
    });
    const { bus, responded } = setup({ llmLocal });

    const first = bus.emit('user:message', { text: 'uno', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmLocal.requests).toHaveLength(1);
    });
    const second = bus.emit('user:message', { text: 'dos', userId: 'u1' });
    await vi.waitFor(() => {
      expect(llmLocal.requests).toHaveLength(2);
    });

    // Los dos están en vuelo a la vez, y el segundo no ve la respuesta del primero.
    expect(responded).toHaveLength(0);
    expect(llmLocal.requests[1]?.context).toContain('Usuario: uno');
    expect(llmLocal.requests[1]?.context).not.toContain('eco: uno');

    // El segundo puede incluso contestar antes que el primero.
    gateFor('dos').resolve();
    await second;
    expect(responded.map((p) => p.text)).toEqual(['eco: dos']);
    gateFor('uno').resolve();
    await first;
    expect(responded.map((p) => p.text)).toEqual(['eco: dos', 'eco: uno']);
  });
});
