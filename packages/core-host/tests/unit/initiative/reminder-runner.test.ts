import { REMINDER_TTL_MS, ReminderStore, type Reminder } from '@proyecto-shiro/core/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createReminderRunner,
  REMINDER_BATCH_MAX,
} from '../../../src/initiative/reminder-runner.js';
import type {
  ReminderTurn,
  ReminderTurnRequest,
  ReminderTurnResult,
} from '../../../src/initiative/reminder-turn.js';
import type { NoticeRouter } from '../../../src/notices/notice-router.js';
import { deferred, makeLogger, type Deferred } from '../../helpers/pipeline-fakes.js';

const start = Date.UTC(2026, 11, 7, 17);
/** Lo que el turno dice en el chat. */
const SPOKEN = 'Oye, toca sacar la pizza.';
const stores: ReminderStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function setup({ wired = true }: { wired?: boolean } = {}) {
  const logger = makeLogger();
  const child = makeLogger();
  const warn = vi.spyOn(child, 'warn');
  const info = vi.spyOn(child, 'info');
  vi.spyOn(logger, 'child').mockReturnValue(child);
  const store = new ReminderStore({ dbPath: ':memory:' });
  stores.push(store);
  const state = {
    clients: 1,
    inFront: true,
    muted: false,
    composing: false,
    idle: true,
    playing: false,
    public: false,
  };
  let clock = start;
  let current: Deferred<ReminderTurnResult> | undefined;
  let textOut = false;
  const turn = vi.fn<ReminderTurn>(() => {
    current = deferred<ReminderTurnResult>();
    textOut = false;
    return current.promise;
  });
  const notify = vi.fn<NoticeRouter['raise']>();
  const runner = createReminderRunner({
    store,
    presence: () => ({
      connected: state.clients > 0,
      inFront: state.clients > 0 && state.inFront,
      muted: state.muted,
      composing: state.composing,
    }),
    clientCount: () => state.clients,
    queueIdle: () => state.idle,
    voicePlaying: () => state.playing,
    publicMode: () => state.public,
    now: () => clock,
    turn,
    ...(wired ? { notify } : {}),
    logger,
  });
  function request(): ReminderTurnRequest {
    const last = turn.mock.lastCall?.[0];
    if (last === undefined) throw new Error('no se abrió ningún turno');
    return last;
  }
  /** El texto sale en el chat con los avisos que se le pasen. */
  function textOutWith(said: readonly Reminder[]): void {
    textOut = true;
    request().onDelivered?.({ turnId: 'aviso', text: SPOKEN, said });
  }
  return {
    state,
    store,
    turn,
    notify,
    runner,
    warn,
    info,
    request,
    tick(elapsed = 0) {
      clock += elapsed;
      runner.tick();
    },
    add(text = 'sacar la pizza', inMs = 5_000, importance: Reminder['importance'] = 'normal') {
      return store.create({ text, dueAt: clock + inMs, now: clock, importance });
    },
    /** El texto del turno sale ahora: el ejecutor mira si hay alguien delante. */
    deliver() {
      textOutWith(request().reminders);
    },
    /** Acaba el turno. Si dijo algo y el texto no había salido antes, sale ahora. */
    async finish(result: Partial<Omit<ReminderTurnResult, 'turnId'>> = {}) {
      if (current === undefined) throw new Error('no hay turno en curso');
      const gate = current;
      current = undefined;
      const said = result.said ?? request().reminders;
      if (said.length > 0 && !textOut) textOutWith(said);
      gate.resolve({ turnId: 'aviso', outcome: 'replied', ...result, said });
      await gate.promise;
    },
  };
}

describe('ejecutor de recordatorios', () => {
  it('dice lo que vence con el dueño delante y lo borra', async () => {
    const ctx = setup();
    const reminder = ctx.add();
    ctx.tick();
    expect(ctx.turn).not.toHaveBeenCalled();
    ctx.tick(5_000);
    expect(ctx.request().reminders).toEqual([reminder]);
    await ctx.finish();
    expect(ctx.store.get(reminder.id)).toBeUndefined();
  });

  it('lo dice sin nadie delante y vuelve a decirlo una sola vez al regresar', async () => {
    const ctx = setup();
    ctx.state.inFront = false;
    const reminder = ctx.add();
    ctx.tick();
    ctx.tick(5_000);
    expect(ctx.request().reminders).toEqual([reminder]);
    ctx.tick(5_000);
    await ctx.finish();
    expect(ctx.store.get(reminder.id)).toMatchObject({ state: 'pending', saidAt: start + 10_000 });
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(1);

    ctx.state.inFront = true;
    ctx.tick();
    expect(ctx.request().reminders).toEqual([
      { ...reminder, state: 'pending', saidAt: start + 10_000 },
    ]);
    // Cuenta quién había cuando salió el texto, no cuando acabó la voz.
    ctx.deliver();
    ctx.state.inFront = false;
    await ctx.finish();
    expect(ctx.store.get(reminder.id)).toBeUndefined();
    ctx.tick();
    ctx.state.inFront = true;
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(2);
  });

  it('si el cliente se desconecta antes de que salga el texto, la repetición sigue debida', async () => {
    const ctx = setup();
    ctx.state.inFront = false;
    const reminder = ctx.add();
    ctx.tick();
    ctx.tick(5_000);
    await ctx.finish();
    expect(ctx.store.get(reminder.id)).toMatchObject({ state: 'pending', saidAt: start + 5_000 });
    ctx.state.inFront = true;
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(2);
    // El modelo sigue redactando la repetición y el texto ya no le llega a nadie.
    ctx.state.clients = 0;
    await ctx.finish();
    expect(ctx.store.get(reminder.id)).toMatchObject({ state: 'pending' });
    ctx.tick();
    ctx.state.clients = 1;
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(3);
    await ctx.finish();
    expect(ctx.store.get(reminder.id)).toBeUndefined();
  });

  it('manda a pendientes lo que vence sin clientes y lo dice al llegar', async () => {
    const ctx = setup();
    ctx.state.clients = 0;
    const reminder = ctx.add();
    ctx.tick();
    ctx.tick(5_000);
    expect(ctx.turn).not.toHaveBeenCalled();
    expect(ctx.store.get(reminder.id)).toEqual({ ...reminder, state: 'pending' });
    ctx.state.clients = 1;
    ctx.tick();
    expect(ctx.request().reminders).toEqual([{ ...reminder, state: 'pending' }]);
    await ctx.finish();
    expect(ctx.store.get(reminder.id)).toBeUndefined();
  });

  it('deja pendientes los avisos incorporados después de la llegada', () => {
    const ctx = setup();
    ctx.tick();
    const reminder = ctx.add();
    ctx.store.markPending(reminder.id);
    ctx.tick(5_000);
    expect(ctx.turn).not.toHaveBeenCalled();
    ctx.state.inFront = false;
    ctx.tick();
    ctx.state.inFront = true;
    ctx.tick();
    expect(ctx.request().reminders.map(({ id }) => id)).toEqual([reminder.id]);
  });

  it.each([
    { condition: 'idle', blocked: false },
    { condition: 'playing', blocked: true },
    { condition: 'composing', blocked: true },
  ] as const)(
    'recuerda la llegada mientras $condition impide hablar',
    async ({ condition, blocked }) => {
      const ctx = setup();
      ctx.state.inFront = false;
      const reminder = ctx.add('aviso de arranque', 0);
      ctx.tick();
      ctx.state.inFront = true;
      ctx.state[condition] = blocked;
      ctx.tick();
      expect(ctx.turn).not.toHaveBeenCalled();
      ctx.state[condition] = !blocked;
      ctx.tick();
      expect(ctx.request().reminders.map(({ id }) => id)).toEqual([reminder.id]);
      await ctx.finish();
    },
  );

  it('espera a que acabe el turno anterior aunque hayan vencido más avisos', async () => {
    const ctx = setup();
    ctx.tick();
    const first = ctx.add();
    const second = ctx.add('regar', 10_000);
    ctx.tick(5_000);
    expect(ctx.request().reminders).toEqual([first]);
    ctx.tick(5_000);
    expect(ctx.turn).toHaveBeenCalledTimes(1);
    await ctx.finish();
    ctx.tick();
    expect(ctx.request().reminders).toEqual([second]);
    await ctx.finish();
  });

  it('dice lo que vence por su hora, sin mirar la importancia, y deja el resto para el siguiente turno', async () => {
    const ctx = setup();
    const low = ctx.add('baja', 1_000, 'low');
    const lateHigh = ctx.add('alta tardía', 4_000, 'high');
    const earlyHigh = ctx.add('alta temprana', 3_000, 'high');
    const normal = Array.from({ length: REMINDER_BATCH_MAX }, (_, index) =>
      ctx.add(`normal ${String(index)}`, 2_000 + index),
    );
    ctx.tick();
    ctx.tick(5_000);
    expect(ctx.request().reminders).toEqual([low, ...normal.slice(0, 9)]);
    await ctx.finish();
    ctx.tick();
    expect(ctx.request().reminders).toEqual([...normal.slice(9), earlyHigh, lateHigh]);
    await ctx.finish();
  });

  it('a la llegada dice lo que vence y después los pendientes, lo más importante primero', async () => {
    const ctx = setup();
    ctx.state.inFront = false;
    const low = ctx.add('baja', 0, 'low');
    const high = ctx.add('alta', 0, 'high');
    const normal = ctx.add('normal', 0);
    const due = ctx.add('vence ahora', 5_000, 'low');
    ctx.tick();
    ctx.state.inFront = true;
    ctx.tick(5_000);
    expect(ctx.request().reminders.map(({ id }) => id)).toEqual([
      due.id,
      high.id,
      normal.id,
      low.id,
    ]);
    await ctx.finish();
  });

  it('dice los pendientes que no cabían en un segundo turno de la misma llegada', async () => {
    const ctx = setup();
    ctx.state.inFront = false;
    const reminders = Array.from({ length: REMINDER_BATCH_MAX + 1 }, (_, index) =>
      ctx.add(`pendiente ${String(index)}`, index - REMINDER_BATCH_MAX),
    );
    ctx.tick();
    ctx.state.inFront = true;
    ctx.tick();
    expect(ctx.request().reminders.map(({ id }) => id)).toEqual(
      reminders.slice(0, 10).map(({ id }) => id),
    );
    await ctx.finish();
    ctx.tick();
    expect(ctx.request().reminders.map(({ id }) => id)).toEqual(
      reminders.slice(10).map(({ id }) => id),
    );
    await ctx.finish();
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(2);
  });

  it('pasa el silencio y consulta si el aviso sigue guardado', async () => {
    const ctx = setup();
    ctx.state.muted = true;
    const reminder = ctx.add();
    ctx.tick();
    ctx.tick(5_000);
    const request = ctx.request();
    expect(request.muted).toBe(true);
    expect(request.stillWanted(reminder.id)).toBe(true);
    ctx.store.remove(reminder.id);
    expect(request.stillWanted(reminder.id)).toBe(false);
    await ctx.finish({ outcome: 'cancelled', stoppedBy: 'empty', said: [] });
    expect(ctx.store.get(reminder.id)).toBeUndefined();
  });

  it.each(['replied', 'empty'] as const)(
    'tras %s no modifica los avisos cancelados entretanto',
    async (mode) => {
      const ctx = setup();
      const reminder = ctx.add();
      const mark = vi.spyOn(ctx.store, 'markPending');
      ctx.tick();
      ctx.tick(5_000);
      ctx.store.remove(reminder.id);
      await ctx.finish(
        mode === 'empty'
          ? { outcome: 'cancelled', stoppedBy: 'empty', said: [] }
          : { outcome: 'replied', said: [] },
      );
      expect(mark).not.toHaveBeenCalled();
      expect(ctx.store.get(reminder.id)).toBeUndefined();
    },
  );

  it('si el dueño cancela antes del texto conserva el aviso pendiente hasta que vuelva', async () => {
    const ctx = setup();
    ctx.state.inFront = false;
    const reminder = ctx.add();
    ctx.tick();
    ctx.state.inFront = true;
    ctx.tick(5_000);
    await ctx.finish({ outcome: 'cancelled', stoppedBy: 'cancel', said: [] });
    expect(ctx.store.get(reminder.id)).toEqual({ ...reminder, state: 'pending' });
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(1);
    ctx.state.inFront = false;
    ctx.tick();
    ctx.state.inFront = true;
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(2);
    await ctx.finish();
  });

  it('si el dueño para la voz borra lo dicho aunque se haya ido y aplaza lo demás', async () => {
    const ctx = setup();
    const first = ctx.add();
    const second = ctx.add('regar');
    ctx.tick();
    ctx.tick(5_000);
    ctx.state.inFront = false;
    await ctx.finish({ outcome: 'cancelled', stoppedBy: 'cancel', said: [first] });
    expect(ctx.store.get(first.id)).toBeUndefined();
    expect(ctx.store.get(second.id)).toEqual({ ...second, state: 'pending' });
  });

  it('retoma los avisos vencidos y pendientes si el dueño escribe antes del texto', async () => {
    const ctx = setup();
    ctx.state.inFront = false;
    const pending = ctx.add('pendiente', 0);
    const due = ctx.add();
    ctx.tick();
    ctx.state.inFront = true;
    ctx.tick(5_000);
    await ctx.finish({ outcome: 'cancelled', stoppedBy: 'owner', said: [] });
    expect(ctx.store.get(pending.id)).toEqual({ ...pending, state: 'pending' });
    expect(ctx.store.get(due.id)).toEqual(due);
    ctx.state.idle = false;
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(1);
    ctx.state.idle = true;
    ctx.tick();
    expect(ctx.request().reminders.map(({ id }) => id)).toEqual([due.id, pending.id]);
    await ctx.finish();
  });

  it('una llegada durante un turno que falla sigue valiendo, pero solo una vez', async () => {
    const ctx = setup();
    ctx.add();
    ctx.tick();
    ctx.tick(5_000);
    ctx.state.inFront = false;
    ctx.tick();
    ctx.state.inFront = true;
    ctx.tick();
    await ctx.finish({ outcome: 'failed', said: [] });
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(2);
    await ctx.finish({ outcome: 'failed', said: [] });
    ctx.tick();
    expect(ctx.turn).toHaveBeenCalledTimes(2);
  });

  it.each(['borrar', 'aplazar'] as const)(
    'si no puede %s el aviso al acabar, no lo repite y reintenta la anotación',
    async (write) => {
      const ctx = setup();
      const reminder = ctx.add();
      ctx.tick();
      ctx.tick(5_000);
      let busy = true;
      const remove = ctx.store.remove.bind(ctx.store);
      const markPending = ctx.store.markPending.bind(ctx.store);
      vi.spyOn(ctx.store, 'remove').mockImplementation((id) => {
        if (busy) throw new Error('almacén ocupado');
        return remove(id);
      });
      vi.spyOn(ctx.store, 'markPending').mockImplementation((id, saidAt) => {
        if (busy) throw new Error('almacén ocupado');
        return markPending(id, saidAt);
      });
      await ctx.finish(write === 'borrar' ? {} : { outcome: 'failed', said: [] });
      expect(ctx.store.get(reminder.id)).toEqual(reminder);
      ctx.tick(5_000);
      ctx.tick(5_000);
      expect(ctx.turn).toHaveBeenCalledTimes(1);
      busy = false;
      ctx.tick(5_000);
      expect(ctx.turn).toHaveBeenCalledTimes(1);
      expect(ctx.store.get(reminder.id)).toEqual(
        write === 'borrar' ? undefined : { ...reminder, state: 'pending' },
      );
    },
  );

  it.each(['fallido', 'rechazado'] as const)(
    'aplaza un turno %s y avisa en el log',
    async (mode) => {
      const ctx = setup();
      const reminder = ctx.add();
      ctx.tick();
      if (mode === 'rechazado') ctx.turn.mockRejectedValueOnce(new Error('turno caído'));
      ctx.tick(5_000);
      if (mode === 'fallido') await ctx.finish({ outcome: 'failed', said: [] });
      else await Promise.resolve();
      expect(ctx.store.get(reminder.id)).toEqual({ ...reminder, state: 'pending' });
      expect(ctx.warn).toHaveBeenCalled();
      ctx.tick(5_000);
      expect(ctx.turn).toHaveBeenCalledTimes(1);
    },
  );

  it('al arrancar pasa a pendientes lo vencido con la app cerrada hasta que llegue el dueño', async () => {
    const ctx = setup();
    ctx.state.inFront = false;
    const reminder = ctx.add('aviso de arranque', -5_000);
    ctx.tick();
    expect(ctx.store.get(reminder.id)).toEqual({ ...reminder, state: 'pending' });
    expect(ctx.turn).not.toHaveBeenCalled();
    ctx.state.inFront = true;
    ctx.tick();
    expect(ctx.request().reminders.map(({ id }) => id)).toEqual([reminder.id]);
    await ctx.finish();
  });

  it('purga y cuenta los avisos caducados sin decirlos', () => {
    const ctx = setup();
    const expired = ctx.add('caducado', -REMINDER_TTL_MS.low, 'low');
    const pending = ctx.add('pendiente caducado', -REMINDER_TTL_MS.normal);
    ctx.store.markPending(pending.id);
    ctx.tick();
    expect(ctx.store.get(expired.id)).toBeUndefined();
    expect(ctx.store.get(pending.id)).toBeUndefined();
    expect(ctx.info).toHaveBeenCalledWith('se purgaron recordatorios caducados', { count: 2 });
    expect(ctx.turn).not.toHaveBeenCalled();
  });

  it('captura un fallo del almacén y vuelve a mirar en el siguiente tic', async () => {
    const ctx = setup();
    const reminder = ctx.add();
    ctx.tick();
    vi.spyOn(ctx.store, 'purgeExpired').mockImplementationOnce(() => {
      throw new Error('almacén caído');
    });
    expect(() => {
      ctx.tick(5_000);
    }).not.toThrow();
    expect(ctx.warn).toHaveBeenCalledTimes(1);
    expect(ctx.turn).not.toHaveBeenCalled();
    ctx.tick();
    expect(ctx.request().reminders).toEqual([reminder]);
    await ctx.finish();
  });

  it('tras dispose no toca el almacén aunque acabe un turno que seguía en marcha', async () => {
    const ctx = setup();
    const reminder = ctx.add();
    ctx.tick(5_000);
    const remove = vi.spyOn(ctx.store, 'remove');
    const markPending = vi.spyOn(ctx.store, 'markPending');
    ctx.runner.dispose();
    await ctx.finish();
    expect(remove).not.toHaveBeenCalled();
    expect(markPending).not.toHaveBeenCalled();
    expect(ctx.store.get(reminder.id)).toBeDefined();
  });

  it('deja de consultar el almacén tras dispose', () => {
    const ctx = setup();
    const due = vi.spyOn(ctx.store, 'due');
    const purge = vi.spyOn(ctx.store, 'purgeExpired');
    ctx.runner.dispose();
    ctx.tick(5_000);
    expect(due).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(ctx.turn).not.toHaveBeenCalled();
  });
});

describe('con un modo público puesto (ADR 0036 §6)', () => {
  it('lo que vence pasa a pendientes y no abre turno', () => {
    const t = setup();
    t.tick();
    const reminder = t.add();
    t.state.public = true;

    t.tick(6_000);

    expect(t.turn).not.toHaveBeenCalled();
    expect(t.store.get(reminder.id)?.state).toBe('pending');
  });

  it('al quitar el modo, los pendientes se dicen como en una llegada', () => {
    const t = setup();
    t.tick();
    const reminder = t.add();
    t.state.public = true;
    t.tick(6_000);
    t.tick(1_000);
    expect(t.turn).not.toHaveBeenCalled();

    t.state.public = false;
    t.tick(1_000);

    expect(t.turn).toHaveBeenCalledTimes(1);
    expect(t.request().reminders.map(({ id }) => id)).toEqual([reminder.id]);
  });

  it('un turno cortado al poner el modo deja sus avisos en pendientes, también el ya dicho', async () => {
    const t = setup();
    t.tick();
    const said = t.add('sacar la pizza');
    const unsaid = t.add('regar las plantas');
    t.tick(6_000);
    expect(t.turn).toHaveBeenCalledTimes(1);
    t.deliver();

    t.state.public = true;
    await t.finish({ outcome: 'cancelled', stoppedBy: 'cancel', said: [said] });

    expect(t.store.get(said.id)?.state).toBe('pending');
    expect(t.store.get(unsaid.id)?.state).toBe('pending');
  });

  it('sin modo público, quien para la voz de un aviso ya dicho lo da por oído', async () => {
    const t = setup();
    t.tick();
    const said = t.add();
    t.tick(6_000);
    t.deliver();

    await t.finish({ outcome: 'cancelled', stoppedBy: 'cancel', said: [said] });

    expect(t.store.get(said.id)).toBeUndefined();
  });
});

describe('ejecutor de recordatorios · avisar por otra vía (SE-2)', () => {
  it('lo pide cuando el texto sale sin nadie delante', async () => {
    const t = setup();
    t.state.inFront = false;
    t.add();
    t.tick();
    t.tick(5_000);
    t.deliver();
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith({
      importance: 'normal',
      text: SPOKEN,
      discreet: 'Tienes un recordatorio.',
      turnId: 'aviso',
    });
    await t.finish();
  });

  it('no lo pide si había alguien delante cuando salió el texto', async () => {
    const t = setup();
    t.add();
    t.tick();
    t.tick(5_000);
    t.deliver();
    // Irse después, con la voz todavía sonando, ya no cuenta.
    t.state.inFront = false;
    await t.finish();
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('la repetición a la llegada no lo pide otra vez', async () => {
    const t = setup();
    t.state.inFront = false;
    t.add();
    t.tick();
    t.tick(5_000);
    await t.finish();
    expect(t.notify).toHaveBeenCalledTimes(1);
    t.state.inFront = true;
    t.tick();
    expect(t.turn).toHaveBeenCalledTimes(2);
    await t.finish();
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it('manda la importancia más alta de los avisos que lleva el turno', async () => {
    const t = setup();
    t.state.inFront = false;
    t.add('sacar la pizza', 5_000, 'low');
    t.add('llamar al médico', 5_000, 'high');
    t.add('regar las plantas', 5_000, 'normal');
    t.tick();
    t.tick(5_000);
    t.deliver();
    expect(t.notify).toHaveBeenCalledWith(
      expect.objectContaining({ importance: 'high', discreet: 'Tienes 3 recordatorios.' }),
    );
    await t.finish();
  });

  it('cuenta solo los avisos que el texto llevó', async () => {
    const t = setup();
    t.state.inFront = false;
    const low = t.add('sacar la pizza', 5_000, 'low');
    t.add('llamar al médico', 5_000, 'high');
    t.tick();
    t.tick(5_000);
    // El dueño canceló el importante mientras el modelo redactaba.
    await t.finish({ said: [low] });
    expect(t.notify).toHaveBeenCalledWith(
      expect.objectContaining({ importance: 'low', discreet: 'Tienes un recordatorio.' }),
    );
  });

  it('no lo pide si el turno acaba sin entregar el texto', async () => {
    const t = setup();
    t.state.inFront = false;
    const reminder = t.add();
    t.tick();
    t.tick(5_000);
    await t.finish({ outcome: 'failed', said: [] });
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.store.get(reminder.id)?.state).toBe('pending');
  });

  it('un fallo al pedirlo no cambia lo que se anota', async () => {
    const t = setup();
    t.notify.mockImplementation(() => {
      throw new Error('sin vías');
    });
    t.state.inFront = false;
    const reminder = t.add();
    t.tick();
    t.tick(5_000);
    await t.finish();
    expect(t.warn).toHaveBeenCalledWith(
      'no se pudo sacar el aviso por otra vía',
      expect.objectContaining({ turnId: 'aviso' }),
    );
    expect(t.store.get(reminder.id)).toMatchObject({ state: 'pending', saidAt: start + 5_000 });
  });

  it('sin nadie a quien pedírselo, lo dice igual y no se queja', async () => {
    const t = setup({ wired: false });
    t.state.inFront = false;
    const reminder = t.add();
    t.tick();
    t.tick(5_000);
    await t.finish();
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.warn).not.toHaveBeenCalled();
    expect(t.store.get(reminder.id)).toMatchObject({ state: 'pending', saidAt: start + 5_000 });
  });
});
