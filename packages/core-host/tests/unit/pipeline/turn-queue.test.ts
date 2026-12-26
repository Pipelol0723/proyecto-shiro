/**
 * La cola de turnos (ADR 0036 §1 y §2, paso IN-1): un turno a la vez, los del
 * dueño primero, y cada uno anunciado al entrar y al acabar.
 *
 * Sin esperas fijas: los turnos se dejan en marcha con promesas que el test
 * resuelve a mano.
 */

import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '@proyecto-shiro/core';
import type { EventMap, MemoryScope, TurnOrigin, TurnOutcome } from '@proyecto-shiro/core';
import { createTurnQueue, type TurnSignals } from '../../../src/pipeline/turn-queue.js';
import { deferred, makeLogger, type Deferred } from '../../helpers/pipeline-fakes.js';

/** Deja correr lo que ya esté listo para ejecutarse. */
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const bus = new EventBus<EventMap>({ logger: makeLogger() });
  const log: string[] = [];
  const accepted: EventMap['turn:accepted'][] = [];
  const ended: EventMap['turn:ended'][] = [];
  bus.on('turn:accepted', (p) => {
    accepted.push(p);
    log.push(`accepted ${p.turnId}`);
  });
  bus.on('turn:ended', (p) => {
    ended.push(p);
    log.push(`ended ${p.turnId} ${p.outcome}`);
  });
  const queue = createTurnQueue({ bus, logger: makeLogger() });
  const signals = new Map<string, TurnSignals>();
  /** Encola un turno que apunta cuándo empieza y, si hay `gate`, lo espera. */
  const add = (
    turnId: string,
    origin: TurnOrigin = 'user',
    gate?: Deferred,
  ): Promise<TurnOutcome> =>
    queue.enqueue({
      turnId,
      origin,
      userId: 'u1',
      run: async (turnSignals) => {
        log.push(`run ${turnId}`);
        signals.set(turnId, turnSignals);
        await gate?.promise;
        return turnSignals.cancelled.aborted ? 'cancelled' : 'replied';
      },
    });
  const started = (turnId: string): Promise<void> =>
    vi.waitFor(() => {
      expect(log).toContain(`run ${turnId}`);
    });
  return { bus, queue, log, accepted, ended, signals, add, started };
}

describe('cola de turnos', () => {
  it('dice qué mensajes del dueño siguen sin acabar: el que atiende y los que esperan', async () => {
    const { queue, add, started } = setup();
    const gate = deferred();
    const first = add('a', 'user', gate);
    const second = add('b', 'user', gate);
    const own = add('c', 'shiro', gate);
    const notice = add('d', 'system', gate);

    await started('a');
    expect(queue.pendingOwnerTurns()).toEqual(['a', 'b']);

    gate.resolve();
    await Promise.all([first, second, own, notice]);
    expect(queue.pendingOwnerTurns()).toEqual([]);
  });

  it('atiende un turno a la vez, por orden de llegada', async () => {
    const { log, add, started } = setup();
    const gate = deferred();
    const first = add('a', 'user', gate);
    const second = add('b');

    await started('a');
    await tick();
    expect(log).not.toContain('run b');

    gate.resolve();
    expect(await Promise.all([first, second])).toEqual(['replied', 'replied']);
    expect(log).toEqual([
      'accepted a',
      'accepted b',
      'run a',
      'ended a replied',
      'run b',
      'ended b replied',
    ]);
  });

  it('un turno del dueño pasa delante de un aviso del sistema que ya esperaba', async () => {
    const { log, add } = setup();
    const gate = deferred();
    const all = [add('a', 'user', gate), add('aviso', 'system'), add('b', 'user')];

    gate.resolve();
    await Promise.all(all);
    expect(log.filter((line) => line.startsWith('run'))).toEqual(['run a', 'run b', 'run aviso']);
  });

  it('anuncia cada turno con su origen, y con el id del mensaje si el cliente puso uno', async () => {
    const { queue, accepted, ended, add } = setup();
    await add('aviso', 'system');
    await queue.enqueue({
      turnId: 'a',
      origin: 'user',
      userId: 'u1',
      messageId: 'm-1',
      run: () => Promise.resolve('silent'),
    });

    expect(accepted).toEqual([
      { turnId: 'aviso', origin: 'system', scope: 'private', userId: 'u1' },
      { turnId: 'a', origin: 'user', scope: 'private', userId: 'u1', messageId: 'm-1' },
    ]);
    expect(ended).toEqual([
      { turnId: 'aviso', origin: 'system', outcome: 'replied', userId: 'u1' },
      { turnId: 'a', origin: 'user', outcome: 'silent', userId: 'u1' },
    ]);
  });

  it('anuncia el disparo de un turno propio y omite la clave si no hay disparo', async () => {
    const { queue, accepted, add } = setup();
    await queue.enqueue({
      turnId: 'propio',
      origin: 'shiro',
      userId: 'u1',
      trigger: { sense: 'app', kind: 'greeting' },
      run: () => Promise.resolve('silent'),
    });
    await add('a');

    expect(accepted[0]?.trigger).toEqual({ sense: 'app', kind: 'greeting' });
    expect(accepted[1]).not.toHaveProperty('trigger');
  });

  it('solo está vacía tras anunciar el final del último turno y mientras siga abierta', async () => {
    const { bus, queue, add, started, log } = setup();
    const gate = deferred();
    const idleAtEnd: boolean[] = [];
    bus.on('turn:ended', () => {
      idleAtEnd.push(queue.idle());
    });

    expect(queue.idle()).toBe(true);
    const first = add('a', 'user', gate);
    await started('a');
    expect(queue.idle()).toBe(false);
    const second = add('b');
    expect(log).not.toContain('run b');
    expect(queue.idle()).toBe(false);

    gate.resolve();
    await Promise.all([first, second]);
    expect(idleAtEnd).toEqual([false, false]);
    expect(queue.idle()).toBe(true);
    queue.dispose();
    expect(queue.idle()).toBe(false);
  });

  it.each<TurnOrigin>(['user', 'system', 'shiro'])(
    'un turno de origen %s desplaza al que está en marcha',
    async (origin) => {
      const { signals, add, started } = setup();
      const gate = deferred();
      const first = add('a', 'shiro', gate);
      await started('a');
      expect(signals.get('a')?.displaced.aborted).toBe(false);

      const second = add('b', origin);
      expect(signals.get('a')?.displaced.aborted).toBe(true);
      gate.resolve();
      await Promise.all([first, second]);
      expect(signals.get('b')?.displaced.aborted).toBe(false);
    },
  );

  it('un turno que ya esperaba también queda desplazado al encolar otro', async () => {
    const { log, signals, add, started } = setup();
    const gate = deferred();
    const first = add('a', 'user', gate);
    await started('a');
    const second = add('b', 'shiro');
    expect(log).not.toContain('run b');
    const third = add('c', 'shiro');

    gate.resolve();
    await Promise.all([first, second, third]);
    expect(signals.get('b')?.displaced.aborted).toBe(true);
    expect(signals.get('c')?.displaced.aborted).toBe(false);
  });

  it('si un turno lanza, acaba como fallido y la cola sigue', async () => {
    const { queue, log, add } = setup();
    const broken = queue.enqueue({
      turnId: 'roto',
      origin: 'user',
      userId: 'u1',
      run: () => Promise.reject(new Error('boom')),
    });
    const after = add('b');

    expect(await broken).toBe('failed');
    expect(await after).toBe('replied');
    expect(log).toContain('ended roto failed');
  });

  it('cuando llega otro mensaje del dueño, el turno en marcha se entera; con un aviso, no', async () => {
    const { signals, add, started } = setup();
    const gate = deferred();
    const first = add('a', 'user', gate);
    await started('a');

    const notice = add('aviso', 'system');
    expect(signals.get('a')?.ownerMovedOn.aborted).toBe(false);
    const second = add('b');
    expect(signals.get('a')?.ownerMovedOn.aborted).toBe(true);
    expect(signals.get('a')?.cancelled.aborted).toBe(false);

    gate.resolve();
    await Promise.all([first, notice, second]);
  });

  it('un turno que empieza con otro mensaje del dueño esperando lo sabe desde el principio', async () => {
    const { signals, add } = setup();
    const gate = deferred();
    const all = [add('a', 'user', gate), add('b'), add('c')];

    gate.resolve();
    await Promise.all(all);
    expect(signals.get('b')?.ownerMovedOn.aborted).toBe(true);
    expect(signals.get('c')?.ownerMovedOn.aborted).toBe(false);
  });

  it('cancelar un turno en marcha le avisa por su señal, y acaba como diga el turno', async () => {
    const { queue, log, signals, add, started } = setup();
    const gate = deferred();
    const first = add('a', 'user', gate);
    await started('a');

    expect(queue.cancel('a')).toBe(true);
    expect(signals.get('a')?.cancelled.aborted).toBe(true);
    gate.resolve();
    expect(await first).toBe('cancelled');
    expect(log).toContain('ended a cancelled');
  });

  it('un turno cancelado mientras esperaba conserva su sitio y empieza ya cancelado', async () => {
    const { queue, log, add, started } = setup();
    const gate = deferred();
    const first = add('a', 'user', gate);
    const second = add('b');
    await started('a');

    expect(queue.cancel('b')).toBe(true);
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual(['replied', 'cancelled']);
    expect(log.slice(-3)).toEqual(['ended a replied', 'run b', 'ended b cancelled']);
  });

  it('un turno cancelado que lanza acaba como cancelado, no como fallido', async () => {
    const { queue, started, log } = setup();
    const gate = deferred();
    const turn = queue.enqueue({
      turnId: 'a',
      origin: 'user',
      userId: 'u1',
      run: async () => {
        log.push('run a');
        await gate.promise;
        throw new Error('abortado');
      },
    });
    await started('a');

    queue.cancel('a');
    gate.resolve();
    expect(await turn).toBe('cancelled');
  });

  it('cancelar un turno que no existe, que ya acabó o ya cancelado no hace nada', async () => {
    const { queue, add, started } = setup();
    expect(queue.cancel('nadie')).toBe(false);

    await add('a');
    expect(queue.cancel('a')).toBe(false);

    const gate = deferred();
    const second = add('b', 'user', gate);
    await started('b');
    expect(queue.cancel('b')).toBe(true);
    expect(queue.cancel('b')).toBe(false);
    gate.resolve();
    await second;
  });

  it('un turno no empieza hasta que su turn:accepted ha salido del todo', async () => {
    const { bus, log, add, started } = setup();
    const delivered = deferred();
    bus.on('turn:accepted', () => delivered.promise);

    const turn = add('a');
    await tick();
    expect(log).toEqual(['accepted a']);

    delivered.resolve();
    await started('a');
    await turn;
  });

  it('un turno ya se puede cancelar desde su propio turn:accepted', async () => {
    const { bus, queue, add } = setup();
    const cancelled: boolean[] = [];
    bus.on('turn:accepted', (p) => {
      cancelled.push(queue.cancel(p.turnId));
    });

    expect(await add('a')).toBe('cancelled');
    expect(cancelled).toEqual([true]);
  });

  it('encolar otro turno desde un turn:accepted no le quita el sitio al primero', async () => {
    const { bus, log, add } = setup();
    let nested: Promise<unknown> | undefined;
    bus.on('turn:accepted', (p) => {
      if (p.turnId === 'a') nested = add('b');
    });

    await add('a');
    await nested;
    expect(log.filter((line) => line.startsWith('run'))).toEqual(['run a', 'run b']);
  });

  it('un mensaje del dueño que llega con un aviso del sistema en marcha también le avisa', async () => {
    const { signals, add, started } = setup();
    const gate = deferred();
    const notice = add('aviso', 'system', gate);
    await started('aviso');

    const message = add('a');
    expect(signals.get('aviso')?.ownerMovedOn.aborted).toBe(true);
    gate.resolve();
    await Promise.all([notice, message]);
  });

  it('un mensaje del dueño ya cancelado no cuenta como alguien esperando', async () => {
    const { queue, signals, add, started } = setup();
    const gate = deferred();
    const all = [add('a', 'user', gate), add('b'), add('c')];
    await started('a');

    queue.cancel('c');
    gate.resolve();
    await Promise.all(all);
    expect(signals.get('b')?.ownerMovedOn.aborted).toBe(false);
  });

  it('al cerrar, lo que esperaba se descarta sin anunciarse y no se acepta nada más', async () => {
    const { queue, log, signals, add, started } = setup();
    const gate = deferred();
    const first = add('a', 'user', gate);
    const second = add('b');
    await started('a');

    queue.dispose();
    // El turno en marcha recibe la orden de parar; el que esperaba no llega a empezar.
    expect(signals.get('a')?.cancelled.aborted).toBe(true);
    expect(await second).toBe('cancelled');
    expect(await add('c')).toBe('cancelled');
    gate.resolve();
    await first;

    expect(log).not.toContain('run b');
    expect(log).not.toContain('ended b cancelled');
    expect(log).not.toContain('accepted c');
  });
});

describe('cola de turnos — turn:cancel (ADR 0036 §2)', () => {
  it('un turn:cancel que llega por el bus cancela ese turno', async () => {
    const { bus, signals, add, started, ended } = setup();
    const gate = deferred();
    const turn = add('a', 'user', gate);
    await started('a');

    await bus.emit('turn:cancel', { turnId: 'a', userId: 'u1' });

    expect(signals.get('a')?.cancelled.aborted).toBe(true);
    gate.resolve();
    await expect(turn).resolves.toBe('cancelled');
    expect(ended).toMatchObject([{ turnId: 'a', outcome: 'cancelled' }]);
  });

  it('un turn:cancel de un turno que no está, o sin un id de texto, no hace nada', async () => {
    const { bus, signals, add, started } = setup();
    const gate = deferred();
    const turn = add('a', 'user', gate);
    await started('a');

    await bus.emit('turn:cancel', { turnId: 'otro', userId: 'u1' });
    // Lo manda un cliente: el tipo de lo que trae no está garantizado.
    await bus.emit('turn:cancel', {
      turnId: 7,
      userId: 'u1',
    } as unknown as EventMap['turn:cancel']);

    expect(signals.get('a')?.cancelled.aborted).toBe(false);
    gate.resolve();
    await expect(turn).resolves.toBe('replied');
  });

  it('al cerrarse deja de escuchar turn:cancel', () => {
    const bus = new EventBus<EventMap>({ logger: makeLogger() });
    const off = vi.fn();
    const on = vi.spyOn(bus, 'on').mockReturnValue(off);
    const queue = createTurnQueue({ bus, logger: makeLogger() });
    expect(on).toHaveBeenCalledWith('turn:cancel', expect.any(Function));

    queue.dispose();

    expect(off).toHaveBeenCalledOnce();
  });
});

describe('cola de turnos — ámbito (ADR 0037 §6)', () => {
  const aborted = (signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) resolve();
      else
        signal.addEventListener(
          'abort',
          () => {
            resolve();
          },
          { once: true },
        );
    });

  /** Una cola a la que se le dice el ámbito, con turnos que se dejan cancelar. */
  function scoped() {
    const bus = new EventBus<EventMap>({ logger: makeLogger() });
    const log: string[] = [];
    bus.on('turn:accepted', (p) => {
      log.push(`accepted ${p.turnId} ${String(p.scope)}`);
    });
    bus.on('turn:ended', (p) => {
      log.push(`ended ${p.turnId} ${p.outcome}`);
    });
    const current: { scope: MemoryScope } = { scope: 'private' };
    const queue = createTurnQueue({ bus, logger: makeLogger(), scope: () => current.scope });
    const add = (turnId: string, gate?: Deferred): Promise<TurnOutcome> =>
      queue.enqueue({
        turnId,
        origin: 'user',
        userId: 'u1',
        run: async (signals, context) => {
          log.push(`run ${turnId} ${context.scope}`);
          if (gate !== undefined) await Promise.race([gate.promise, aborted(signals.cancelled)]);
          return signals.cancelled.aborted ? 'cancelled' : 'replied';
        },
      });
    return { bus, queue, log, current, add };
  }

  it('sin nadie que diga el ámbito, cada turno es privado', async () => {
    const { queue, accepted } = setup();
    const seen: MemoryScope[] = [];
    await queue.enqueue({
      turnId: 'a',
      origin: 'user',
      userId: 'u1',
      run: (_signals, context) => {
        seen.push(context.scope);
        return Promise.resolve('replied');
      },
    });

    expect(accepted[0]?.scope).toBe('private');
    expect(seen).toEqual(['private']);
  });

  it('fija el ámbito al aceptar el turno, aunque cambie mientras espera', async () => {
    const { log, current, add } = scoped();
    const gate = deferred();
    const first = add('a', gate);
    const second = add('b');
    current.scope = 'public';
    const third = add('c');

    gate.resolve();
    await Promise.all([first, second, third]);

    expect(log.filter((line) => !line.startsWith('ended'))).toEqual([
      'accepted a private',
      'accepted b private',
      'accepted c public',
      'run a private',
      'run b private',
      'run c public',
    ]);
  });

  it('cancelScope para los turnos de ese ámbito, en marcha o esperando, y resuelve cuando han acabado', async () => {
    const { queue, log, current, add } = scoped();
    const first = add('a', deferred());
    const second = add('b');
    current.scope = 'public';
    const third = add('c');
    await vi.waitFor(() => {
      expect(log).toContain('run a private');
    });

    await queue.cancelScope('private');
    const whenResolved = [...log];

    expect(whenResolved).toContain('ended a cancelled');
    expect(whenResolved).toContain('ended b cancelled');
    expect(await Promise.all([first, second, third])).toEqual([
      'cancelled',
      'cancelled',
      'replied',
    ]);
    expect(log).toContain('run c public');
  });

  it('cancelScope no toca los turnos de otro ámbito', async () => {
    const { queue, current, add } = scoped();
    current.scope = 'public';
    const gate = deferred();
    const turn = add('a', gate);

    await queue.cancelScope('private');
    gate.resolve();

    expect(await turn).toBe('replied');
  });

  it('cancelScope espera también al turno que ya acabó y aún anuncia su final', async () => {
    const { bus, queue, log, add } = scoped();
    const slow = deferred();
    bus.on('turn:ended', () => slow.promise);
    const turn = add('a');
    await vi.waitFor(() => {
      expect(log).toContain('ended a replied');
    });

    let resolved = false;
    const cancelling = queue.cancelScope('private').then(() => {
      resolved = true;
    });
    await tick();
    expect(resolved).toBe(false);

    slow.resolve();
    await cancelling;
    expect(await turn).toBe('replied');
  });

  it('al cerrar la cola, quien esperaba a cancelScope deja de esperar aunque el turno no atienda', async () => {
    const { queue, add } = scoped();
    const gate = deferred();
    const started = deferred();
    // Un turno que no mira si lo han cancelado.
    const deaf = queue.enqueue({
      turnId: 'sordo',
      origin: 'user',
      userId: 'u1',
      run: async () => {
        started.resolve();
        await gate.promise;
        return 'replied';
      },
    });
    const waitingTurn = add('b');
    await started.promise;

    const cancelling = queue.cancelScope('private');
    queue.dispose();

    await expect(cancelling).resolves.toBeUndefined();
    await expect(waitingTurn).resolves.toBe('cancelled');
    gate.resolve();
    await deaf;
  });
});
