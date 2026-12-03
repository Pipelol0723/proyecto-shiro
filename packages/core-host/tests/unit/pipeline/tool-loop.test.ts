/**
 * Tests del wiring del loop tool-use (`tool-loop.ts`): que `buildToolDefs`
 * produce definiciones con JSON Schema y que `makeToolExecutor` aplica el
 * gate de permisos (auto ejecuta, confirm pide aprobación).
 */

import { describe, expect, it, vi } from 'vitest';
import { Logger } from '@proyecto-shiro/core';
import type { MemoryEntry, ToolContext } from '@proyecto-shiro/core';
import { buildToolDefs, makeToolExecutor } from '../../../src/pipeline/tool-loop.js';
import type { ApprovalGate, ApprovalRequest } from '../../../src/pipeline/approval-gate.js';
import { fakeTool, registryWith } from '../../helpers/pipeline-fakes.js';

function ctx(): ToolContext {
  return { logger: new Logger('error', { module: 'test' }), userId: 'me' };
}

/** Gate de prueba que aprueba/rechaza sin tocar el bus. */
function gateStub(approved: boolean): ApprovalGate {
  return {
    requestApproval: vi.fn(() => Promise.resolve(approved)),
    dispose: vi.fn(),
  };
}

describe('buildToolDefs', () => {
  it('convierte las tools a definiciones con JSON Schema', () => {
    const defs = buildToolDefs(registryWith([fakeTool()]));
    expect(defs).toHaveLength(1);
    expect(defs[0]?.name).toBe('fs_read');
    expect(defs[0]?.inputSchema).toMatchObject({ type: 'object' });
  });
});

describe('makeToolExecutor', () => {
  it('si el permiso se retira porque llegó otro mensaje, no ejecuta y lo dice tal cual', async () => {
    const exec = vi.fn(() => Promise.resolve({ ok: true, output: 'x' }));
    const reg = registryWith([
      fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute: exec }),
    ]);
    const withdraw = new AbortController();
    const gate: ApprovalGate = {
      requestApproval: vi.fn(() => {
        withdraw.abort();
        return Promise.resolve(false);
      }),
      dispose: vi.fn(),
    };
    const recorded: MemoryEntry[] = [];
    const run = makeToolExecutor(
      reg,
      ctx(),
      new Logger('error'),
      gate,
      (entry) => recorded.push(entry),
      { id: 't1', ownerMovedOn: withdraw.signal },
    );

    const res = await run('fs_write', { path: 'a.txt' });

    expect(gate.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ toolId: 'fs:write', withdrawOn: withdraw.signal }),
    );
    expect(exec).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
    expect(res.output).toContain('otro mensaje');
    expect(recorded[0]?.text).toContain('otro mensaje');
    expect(recorded[0]?.metadata).toMatchObject({ approved: false });
  });

  it('ejecuta una tool auto sin pedir aprobación', async () => {
    const exec = vi.fn(() => Promise.resolve({ ok: true, output: 'hola' }));
    const reg = registryWith([fakeTool({ execute: exec })]);
    const gate = gateStub(true);
    const run = makeToolExecutor(reg, ctx(), new Logger('error'), gate);

    const res = await run('fs_read', { path: 'a.txt' });

    expect(exec).toHaveBeenCalledWith({ path: 'a.txt' }, expect.anything());
    expect(gate.requestApproval).not.toHaveBeenCalled();
    expect(res).toEqual({ ok: true, output: 'hola' });
  });

  it('ejecuta una tool confirm cuando el usuario la aprueba', async () => {
    const exec = vi.fn(() => Promise.resolve({ ok: true, output: 'escrito' }));
    const reg = registryWith([
      fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute: exec }),
    ]);
    const gate = gateStub(true);
    const run = makeToolExecutor(reg, ctx(), new Logger('error'), gate);

    const res = await run('fs_write', { path: 'a.txt' });

    expect(gate.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ toolId: 'fs:write', toolName: 'fs_write', userId: 'me' }),
    );
    expect(exec).toHaveBeenCalled();
    expect(res).toEqual({ ok: true, output: 'escrito' });
  });

  it('NO ejecuta una tool confirm cuando el usuario la rechaza', async () => {
    const exec = vi.fn(() => Promise.resolve({ ok: true, output: 'x' }));
    const reg = registryWith([
      fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute: exec }),
    ]);
    const gate = gateStub(false);
    const run = makeToolExecutor(reg, ctx(), new Logger('error'), gate);

    const res = await run('fs_write', { path: 'a.txt' });

    expect(gate.requestApproval).toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
    expect(res.output).toContain('no aprobó');
  });

  it('tool desconocida → error', async () => {
    const run = makeToolExecutor(
      registryWith([fakeTool()]),
      ctx(),
      new Logger('error'),
      gateStub(true),
    );
    const res = await run('no_existe', {});
    expect(res.ok).toBe(false);
    expect(res.output).toContain('desconocida');
  });

  it('propaga el error de una tool auto que falla', async () => {
    const reg = registryWith([
      fakeTool({ execute: () => Promise.resolve({ ok: false, output: '', error: 'no existe' }) }),
    ]);
    const run = makeToolExecutor(reg, ctx(), new Logger('error'), gateStub(true));

    const res = await run('fs_read', { path: 'x' });

    expect(res.ok).toBe(false);
    expect(res.output).toBe('no existe');
  });
});

describe('makeToolExecutor — registro de turnos tool (ADR 0022 §6)', () => {
  it('registra un turno tool tras ejecutar una auto (approved=null)', async () => {
    const reg = registryWith([fakeTool()]);
    const record = vi.fn();
    const run = makeToolExecutor(reg, ctx(), new Logger('error'), gateStub(true), record);

    await run('fs_read', { path: 'a.txt' });

    expect(record).toHaveBeenCalledTimes(1);
    const entry = record.mock.calls[0]?.[0] as MemoryEntry;
    expect(entry.role).toBe('tool');
    expect(entry.metadata).toMatchObject({
      kind: 'tool',
      toolId: 'fs:read',
      result: { ok: true, output: 'contenido' },
      approved: null,
    });
  });

  it('registra approved=true cuando una confirm se aprueba y ejecuta', async () => {
    const reg = registryWith([
      fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm' }),
    ]);
    const record = vi.fn();
    const run = makeToolExecutor(reg, ctx(), new Logger('error'), gateStub(true), record);

    await run('fs_write', { path: 'a.txt' });

    const entry = record.mock.calls[0]?.[0] as MemoryEntry;
    expect(entry.metadata).toMatchObject({ toolId: 'fs:write', approved: true });
  });

  it('registra approved=false y no-ejecución cuando una confirm se rechaza', async () => {
    const exec = vi.fn(() => Promise.resolve({ ok: true, output: 'x' }));
    const reg = registryWith([
      fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute: exec }),
    ]);
    const record = vi.fn();
    const run = makeToolExecutor(reg, ctx(), new Logger('error'), gateStub(false), record);

    await run('fs_write', { path: 'a.txt' });

    expect(exec).not.toHaveBeenCalled();
    const entry = record.mock.calls[0]?.[0] as MemoryEntry;
    expect(entry.metadata).toMatchObject({ approved: false, result: { ok: false } });
    expect(entry.text).toContain('no me lo aprobaste');
  });

  it('no registra nada para una tool desconocida', async () => {
    const record = vi.fn();
    const run = makeToolExecutor(
      registryWith([fakeTool()]),
      ctx(),
      new Logger('error'),
      gateStub(true),
      record,
    );

    await run('no_existe', {});

    expect(record).not.toHaveBeenCalled();
  });
});

describe('makeToolExecutor — turno cancelado (ADR 0036 §2)', () => {
  it('con el turno ya cancelado no ejecuta, no pregunta y no deja nota', async () => {
    const exec = vi.fn(() => Promise.resolve({ ok: true, output: 'x' }));
    const reg = registryWith([
      fakeTool({ execute: exec }),
      fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute: exec }),
    ]);
    const gate = gateStub(true);
    const recorded: MemoryEntry[] = [];
    const run = makeToolExecutor(
      reg,
      ctx(),
      new Logger('error'),
      gate,
      (entry) => recorded.push(entry),
      { id: 't1', cancelled: AbortSignal.abort() },
    );

    const read = await run('fs_read', { path: 'a.txt' });
    const write = await run('fs_write', { path: 'a.txt' });

    expect(exec).not.toHaveBeenCalled();
    expect(gate.requestApproval).not.toHaveBeenCalled();
    expect(read.ok).toBe(false);
    expect(read.output).toContain('cancel');
    expect(write.output).toContain('cancel');
    expect(recorded).toEqual([]);
  });

  it('cancelar el turno retira un permiso pendiente, sin ejecutar ni dejar nota', async () => {
    const exec = vi.fn(() => Promise.resolve({ ok: true, output: 'x' }));
    const reg = registryWith([
      fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute: exec }),
    ]);
    const cancel = new AbortController();
    const movedOn = new AbortController();
    let withdrawOn: AbortSignal | undefined;
    const gate: ApprovalGate = {
      requestApproval: vi.fn((req: ApprovalRequest) => {
        withdrawOn = req.withdrawOn;
        cancel.abort();
        return Promise.resolve(false);
      }),
      dispose: vi.fn(),
    };
    const recorded: MemoryEntry[] = [];
    const run = makeToolExecutor(
      reg,
      ctx(),
      new Logger('error'),
      gate,
      (entry) => recorded.push(entry),
      { id: 't1', ownerMovedOn: movedOn.signal, cancelled: cancel.signal },
    );

    const res = await run('fs_write', { path: 'a.txt' });

    // La señal que retira el permiso atiende a las dos causas.
    expect(withdrawOn?.aborted).toBe(true);
    expect(exec).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
    expect(res.output).toContain('cancel');
    expect(recorded).toEqual([]);
  });
});

describe('makeToolExecutor — cancelado con el permiso concedido (ADR 0036 §2)', () => {
  it('si el «sí» llega a la vez que la cancelación, la acción no empieza', async () => {
    const exec = vi.fn(() => Promise.resolve({ ok: true, output: 'x' }));
    const reg = registryWith([
      fakeTool({ id: 'fs:write', name: 'fs_write', permissionTier: 'confirm', execute: exec }),
    ]);
    const cancel = new AbortController();
    const gate: ApprovalGate = {
      requestApproval: vi.fn(() => {
        cancel.abort();
        return Promise.resolve(true);
      }),
      dispose: vi.fn(),
    };
    const recorded: MemoryEntry[] = [];
    const run = makeToolExecutor(
      reg,
      ctx(),
      new Logger('error'),
      gate,
      (entry) => recorded.push(entry),
      { id: 't1', cancelled: cancel.signal },
    );

    const res = await run('fs_write', { path: 'a.txt' });

    expect(exec).not.toHaveBeenCalled();
    expect(res.ok).toBe(false);
    expect(res.output).toContain('cancel');
    expect(recorded).toEqual([]);
  });
});
