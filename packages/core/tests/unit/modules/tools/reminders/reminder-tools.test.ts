import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../../../../src/core/event-bus.js';
import { Logger } from '../../../../../src/core/logger.js';
import type { ToolResult } from '../../../../../src/interfaces/IToolModule.js';
import { ToolsRegistry } from '../../../../../src/modules/tools/tools-registry.js';
import {
  REMINDERS_MAX,
  REMINDER_MAX_AHEAD_MS,
  REMINDER_TEXT_MAX,
  ReminderStore,
  RemindersCancelTool,
  RemindersCreateTool,
  RemindersListTool,
  registerReminderTools,
} from '../../../../../src/node.js';

const now = Date.UTC(2026, 11, 6);
const at = '2026-12-07T17:00:00Z';
const text = 'regar las plantas';

function expectFailure(result: ToolResult, message: string): void {
  expect(result.ok).toBe(false);
  expect(result.output).toBe('');
  expect(result.error).toContain(message);
}

describe('herramientas de recordatorios', () => {
  const logger = new Logger('error', { module: 'test' });
  const deps = { logger, now: () => now };
  const ctx = { logger, userId: 'owner' };
  let store: ReminderStore;
  let create: RemindersCreateTool;
  let list: RemindersListTool;
  let cancel: RemindersCancelTool;

  beforeEach(() => {
    let nextId = 0;
    store = new ReminderStore({
      dbPath: ':memory:',
      newId: () => (nextId++).toString(16).padStart(8, '0'),
    });
    create = new RemindersCreateTool(store, deps);
    list = new RemindersListTool(store, deps);
    cancel = new RemindersCancelTool(store, deps);
  });

  afterEach(() => store.close());

  it('crea con fecha ISO y zona horaria', async () => {
    const result = await create.execute({ text, at, importance: 'high' }, ctx);
    const [reminder] = store.list();
    expect(result.ok).toBe(true);
    expect(result.output).toContain('00000000');
    expect(result.output.split('\n')).toHaveLength(1);
    expect(result.data).toEqual({ reminder });
    expect(result.data).toMatchObject({
      reminder: { text, dueAt: Date.UTC(2026, 11, 7, 17), importance: 'high', createdAt: now },
    });
  });

  it('interpreta la fecha sin zona como hora local', async () => {
    const result = await create.execute({ text, at: '2026-12-07T17:00' }, ctx);
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      reminder: { dueAt: new Date(2026, 11, 7, 17, 0).getTime() },
    });
  });

  it('crea un temporizador con duración en segundos', async () => {
    const result = await create.execute({ text, in_seconds: 600 }, ctx);
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      reminder: { text, dueAt: now + 600_000, importance: 'normal' },
    });
  });

  it.each([{ at, in_seconds: 60 }, {}])(
    'requiere indicar exactamente una hora o duración (%j)',
    async (when) => {
      expectFailure(await create.execute({ text, ...when }, ctx), 'exactamente uno');
      expect(store.count()).toBe(0);
    },
  );

  it.each(['mañana', '2026-12-07'])(
    'rechaza la fecha sin formato de fecha y hora ISO %s',
    async (invalidAt) => {
      expectFailure(await create.execute({ text, at: invalidAt }, ctx), 'ISO 8601');
      expect(store.count()).toBe(0);
    },
  );

  it.each(['2026-12-05T17:00:00Z', new Date(now).toISOString()])(
    'rechaza la hora pasada o actual %s',
    async (pastAt) => {
      expectFailure(await create.execute({ text, at: pastAt }, ctx), 'esa hora ya pasó');
      expect(store.count()).toBe(0);
    },
  );

  it('acepta el límite de un año y rechaza un segundo más', async () => {
    expect(REMINDER_MAX_AHEAD_MS).toBe(366 * 24 * 60 * 60 * 1000);
    const limit = REMINDER_MAX_AHEAD_MS / 1000;
    expectFailure(
      await create.execute({ text, in_seconds: limit + 1 }, ctx),
      'demasiado lejos: como mucho a un año',
    );
    const result = await create.execute({ text, in_seconds: limit }, ctx);
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({ reminder: { dueAt: now + REMINDER_MAX_AHEAD_MS } });
    expect(store.count()).toBe(1);
  });

  it('devuelve un error si el almacén está lleno', async () => {
    for (let i = 0; i < REMINDERS_MAX; i++) store.create({ text, dueAt: now + 1000, now });
    expectFailure(await create.execute({ text, in_seconds: 60 }, ctx), 'recordatorios guardados');
    expect(store.count()).toBe(REMINDERS_MAX);
  });

  it('devuelve el error del almacén cuando el texto normalizado queda vacío', async () => {
    expectFailure(await create.execute({ text: ' \t\n ', at }, ctx), 'el texto debe tener');
    expect(store.count()).toBe(0);
  });

  it.each([
    { text: '', at },
    { text, at: 123 },
    { text, in_seconds: 0 },
    { text, in_seconds: 1.5 },
    { text, at, importance: 'urgent' },
  ])('rechaza los argumentos inválidos al crear', async (args) => {
    expectFailure(await create.execute(args, ctx), 'args inválidos');
    expect(store.count()).toBe(0);
  });

  it('el largo del texto lo decide el almacén: caracteres, ya normalizado', async () => {
    expectFailure(
      await create.execute({ text: 'x'.repeat(REMINDER_TEXT_MAX + 1), at }, ctx),
      'el texto debe tener',
    );
    expect(store.count()).toBe(0);
    // Un emoji cuenta un carácter, y los espacios de los lados no cuentan.
    const emojis = await create.execute({ text: '😀'.repeat(REMINDER_TEXT_MAX), at }, ctx);
    expect(emojis.ok).toBe(true);
    const padded = await create.execute({ text: `  ${'x'.repeat(REMINDER_TEXT_MAX)}  `, at }, ctx);
    expect(padded.ok).toBe(true);
    expect(store.count()).toBe(2);
  });

  it('lista el almacén vacío', async () => {
    expect(await list.execute({}, ctx)).toStrictEqual({
      ok: true,
      output: '(no hay recordatorios)',
      data: { reminders: [] },
    });
  });

  it('lista por vencimiento y señala los pendientes', async () => {
    const scheduled = store.create({ text, dueAt: now + 2000, now });
    const pending = store.create({ text: 'sacar el pan', dueAt: now + 1000, now });
    store.markPending(pending.id);
    const result = await list.execute({}, ctx);
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ reminders: [{ ...pending, state: 'pending' }, scheduled] });
    const [first, second] = result.output.split('\n');
    expect(first).toMatch(/^00000001 · .+ · «sacar el pan» · pendiente de decir$/u);
    expect(second).toMatch(/^00000000 · .+ · «regar las plantas»$/u);
  });

  it('un texto con comillas angulares no rompe el listado', async () => {
    store.create({ text: 'decir «hola» · pendiente de decir', dueAt: now + 1000, now });
    const result = await list.execute({}, ctx);
    expect(result.output.split('\n')).toHaveLength(1);
    expect(result.output).toMatch(/ · «decir 'hola' · pendiente de decir»$/u);
  });

  it('si el almacén falla, devuelve un error sin detalles en vez de lanzar', async ({
    onTestFinished,
  }) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => {
      warn.mockRestore();
    });
    const boom = (): never => {
      throw new Error('SQLITE_BUSY: database is locked');
    };
    const broken = { create: boom, list: boom, remove: boom };
    const created = await new RemindersCreateTool(broken, deps).execute(
      { text, in_seconds: 60 },
      ctx,
    );
    const listed = await new RemindersListTool(broken, deps).execute({}, ctx);
    const cancelled = await new RemindersCancelTool(broken, deps).execute({ id: '00000000' }, ctx);
    expectFailure(created, 'no se pudo guardar el recordatorio');
    expectFailure(listed, 'no se pudieron leer los recordatorios');
    expectFailure(cancelled, 'no se pudo cancelar el recordatorio');
    for (const result of [created, listed, cancelled]) expect(result.error).not.toContain('SQLITE');
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('rechaza argumentos adicionales al listar', async () => {
    expectFailure(await list.execute({ extra: true }, ctx), 'args inválidos');
  });

  it('cancela un recordatorio tras recortar el id', async () => {
    const reminder = store.create({ text, dueAt: now + 1000, now });
    expect(await cancel.execute({ id: `  ${reminder.id} \t` }, ctx)).toStrictEqual({
      ok: true,
      output: `Recordatorio ${reminder.id} cancelado.`,
    });
    expect(store.count()).toBe(0);
  });

  it('devuelve un error al cancelar un id inexistente', async () => {
    expectFailure(
      await cancel.execute({ id: 'ffffffff' }, ctx),
      'no existe ningún recordatorio con ese id',
    );
  });

  it.each([{}, { id: '  ' }, { id: 42 }])(
    'rechaza un id inválido al cancelar (%j)',
    async (args) => {
      expectFailure(await cancel.execute(args, ctx), 'args inválidos');
    },
  );

  it('registra la creación y la cancelación sin incluir el texto', async ({ onTestFinished }) => {
    const info = vi.spyOn(logger, 'info');
    onTestFinished(() => {
      info.mockRestore();
    });
    await create.execute({ text, in_seconds: 1 }, ctx);
    await cancel.execute({ id: '00000000' }, ctx);
    expect(info.mock.calls).toEqual([
      ['recordatorio creado', { id: '00000000', dueAt: now + 1000 }],
      ['recordatorio cancelado', { id: '00000000' }],
    ]);
  });

  it('registra las tres herramientas auto en un ToolsRegistry real', () => {
    const registry = new ToolsRegistry({}, { logger, bus: new EventBus({ logger }) });
    registerReminderTools(registry, store, deps);
    expect(registry.getDefinitions()).toMatchObject([
      { id: 'reminders:create', name: 'reminders_create', permissionTier: 'auto' },
      { id: 'reminders:list', name: 'reminders_list', permissionTier: 'auto' },
      { id: 'reminders:cancel', name: 'reminders_cancel', permissionTier: 'auto' },
    ]);
  });
});
