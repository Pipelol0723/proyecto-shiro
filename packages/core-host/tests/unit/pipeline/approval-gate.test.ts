/**
 * Tests del `ApprovalGate`: correlación por `requestId`, timeout, e
 * indiferencia ante respuestas que no casan.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus, Logger } from '@proyecto-shiro/core';
import type { EventMap, IEventBus } from '@proyecto-shiro/core';
import { createApprovalGate } from '../../../src/pipeline/approval-gate.js';

function makeBus(): IEventBus<EventMap> {
  return new EventBus({ logger: new Logger('error') });
}

const req = { toolId: 'fs:write', toolName: 'fs_write', argsPreview: '{}', userId: 'me' };

/** Espera al `tool:requires-approval` que emite el gate y devuelve su requestId. */
function captureRequestId(bus: IEventBus<EventMap>): Promise<string> {
  return new Promise<string>((resolve) => {
    bus.on('tool:requires-approval', (p) => {
      resolve(p.requestId);
    });
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('createApprovalGate', () => {
  it('la petición de un turno lleva su turnId; la que no es de un turno, no', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const asked: EventMap['tool:requires-approval'][] = [];
    bus.on('tool:requires-approval', (p) => {
      asked.push(p);
    });

    void gate.requestApproval({ ...req, turnId: 't1' });
    void gate.requestApproval(req);
    await vi.waitFor(() => {
      expect(asked).toHaveLength(2);
    });

    expect(asked[0]?.turnId).toBe('t1');
    expect(asked[1]).not.toHaveProperty('turnId');
    gate.dispose();
  });

  it('una petición retirada mientras esperaba resuelve false y ya no admite respuesta', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const captured = captureRequestId(bus);
    const withdraw = new AbortController();

    const decision = gate.requestApproval({ ...req, withdrawOn: withdraw.signal });
    const requestId = await captured;
    withdraw.abort();

    await expect(decision).resolves.toBe(false);
    // Una respuesta tardía no encuentra a nadie esperando.
    await bus.emit('tool:approval', { requestId, approved: true, userId: 'me' });
    gate.dispose();
  });

  it('una petición que nace retirada no llega a preguntarse', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const asked = vi.fn();
    bus.on('tool:requires-approval', asked);
    const withdraw = new AbortController();
    withdraw.abort();

    await expect(gate.requestApproval({ ...req, withdrawOn: withdraw.signal })).resolves.toBe(
      false,
    );
    expect(asked).not.toHaveBeenCalled();
    gate.dispose();
  });

  it('la señal de retirada no viaja en el evento, y una petición contestada deja de escucharla', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const received = new Promise<EventMap['tool:requires-approval']>((resolve) => {
      bus.on('tool:requires-approval', resolve);
    });
    const withdraw = new AbortController();
    const stopListening = vi.spyOn(withdraw.signal, 'removeEventListener');

    const decision = gate.requestApproval({ ...req, withdrawOn: withdraw.signal });
    const event = await received;
    expect(event).not.toHaveProperty('withdrawOn');
    await bus.emit('tool:approval', { requestId: event.requestId, approved: true, userId: 'me' });

    await expect(decision).resolves.toBe(true);
    expect(stopListening).toHaveBeenCalledWith('abort', expect.any(Function));
    gate.dispose();
  });

  it('emite tool:requires-approval con los datos de la tool', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const received = new Promise<EventMap['tool:requires-approval']>((resolve) => {
      bus.on('tool:requires-approval', resolve);
    });

    void gate.requestApproval(req);
    const event = await received;

    expect(event).toMatchObject({ toolId: 'fs:write', toolName: 'fs_write', userId: 'me' });
    expect(event.requestId).toBeTruthy();
    gate.dispose();
  });

  it('resuelve true cuando llega tool:approval con el requestId correcto', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const captured = captureRequestId(bus);

    const decision = gate.requestApproval(req);
    const requestId = await captured;
    await bus.emit('tool:approval', { requestId, approved: true, userId: 'me' });

    await expect(decision).resolves.toBe(true);
    gate.dispose();
  });

  it('resuelve false cuando el usuario rechaza', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const captured = captureRequestId(bus);

    const decision = gate.requestApproval(req);
    const requestId = await captured;
    await bus.emit('tool:approval', { requestId, approved: false, userId: 'me' });

    await expect(decision).resolves.toBe(false);
    gate.dispose();
  });

  // El payload llega de un cliente por el bus: nada garantiza que sea booleano.
  it.each([
    ['la cadena "false"', 'false'],
    ['la cadena "true"', 'true'],
    ['el número 1', 1],
    ['un objeto', {}],
  ])('no aprueba si approved es %s', async (_label, value) => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const captured = captureRequestId(bus);

    const decision = gate.requestApproval(req);
    const requestId = await captured;
    await bus.emit('tool:approval', {
      requestId,
      approved: value as unknown as boolean,
      userId: 'me',
    });

    await expect(decision).resolves.toBe(false);
    gate.dispose();
  });

  it('ignora un tool:approval con requestId que no casa', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));
    const captured = captureRequestId(bus);

    const decision = gate.requestApproval(req);
    const requestId = await captured;
    // Respuesta de otra petición: no debe resolver la nuestra.
    await bus.emit('tool:approval', { requestId: 'otro-id', approved: true, userId: 'me' });
    // La respuesta correcta sí la resuelve.
    await bus.emit('tool:approval', { requestId, approved: false, userId: 'me' });

    await expect(decision).resolves.toBe(false);
    gate.dispose();
  });

  it('resuelve false por timeout si nadie responde', async () => {
    vi.useFakeTimers();
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'), { timeoutMs: 1_000 });

    const decision = gate.requestApproval(req);
    await vi.advanceTimersByTimeAsync(1_001);

    await expect(decision).resolves.toBe(false);
    gate.dispose();
  });

  it('dispose resuelve las pendientes como false', async () => {
    const bus = makeBus();
    const gate = createApprovalGate(bus, new Logger('error'));

    const decision = gate.requestApproval(req);
    gate.dispose();

    await expect(decision).resolves.toBe(false);
  });
});
