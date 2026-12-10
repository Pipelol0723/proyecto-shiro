import {
  EventBus,
  Logger,
  type ActivityMode,
  type EventMap,
  type Note,
  type TurnOutcome,
} from '@proyecto-shiro/core';
import { describe, expect, it, vi } from 'vitest';
import type { Judge, JudgeVerdict } from '../../../src/initiative/judge.js';
import type { OwnTurn, OwnTurnResult } from '../../../src/initiative/own-turn.js';
import { regulate } from '../../../src/initiative/regulator.js';
import {
  createSpontaneous,
  type PacingStore,
  type SpontaneousOptions,
  type SpontaneousSkip,
} from '../../../src/initiative/spontaneous.js';
import { deferred } from '../../helpers/pipeline-fakes.js';

const note: Note = {
  id: 'a1',
  kind: 'topic',
  text: 'Iba a probar la voz nueva',
  state: 'open',
  yearly: false,
  importance: 'normal',
  sourceIds: [],
  createdAt: '2026-12-01T12:00:00Z',
  updatedAt: '2026-12-01T12:00:00Z',
  raiseCount: 0,
};

const hour = 60 * 60_000;
const startTime = 10 * hour;
const present = { connected: true, inFront: true, muted: false, composing: false };
const replied: OwnTurnResult = { opened: true, turnId: 'propio', outcome: 'replied' };

function setup() {
  const logger = new Logger('error');
  const child = logger.child({ module: 'Spontaneous' });
  vi.spyOn(logger, 'child').mockReturnValue(child);
  const warn = vi.spyOn(child, 'warn');
  const debug = vi.spyOn(child, 'debug');
  const bus = new EventBus<EventMap>({ logger });
  const regulation = vi.fn(() => regulate('normal', { kinds: {} }));
  const capStatus = vi.fn<SpontaneousOptions['capStatus']>().mockReturnValue('under');
  const queueIdle = vi.fn(() => true);
  const presence = vi.fn(() => present);
  const voicePlaying = vi.fn(() => false);
  const inCall = vi.fn(() => false);
  const activity = vi.fn<() => ActivityMode>(() => 'none');
  const judge = {
    ask: vi.fn<Judge['ask']>().mockResolvedValue(true),
    verdict: vi.fn<Judge['verdict']>().mockResolvedValue('yes'),
    dispose: vi.fn(),
  };
  const notes = {
    pick: vi.fn<NonNullable<SpontaneousOptions['notes']>['pick']>().mockReturnValue(note),
    refresh: vi.fn<NonNullable<SpontaneousOptions['notes']>['refresh']>().mockReturnValue(note),
    defer: vi.fn<NonNullable<SpontaneousOptions['notes']>['defer']>(),
  };
  const ownTurn = vi.fn<OwnTurn>().mockResolvedValue(replied);
  const store = {
    getPacing: vi.fn<PacingStore['getPacing']>().mockReturnValue({ unanswered: 0 }),
    recordAttemptEnd: vi.fn<PacingStore['recordAttemptEnd']>(),
    setUnanswered: vi.fn<PacingStore['setUnanswered']>(),
  };
  let time = startTime;
  const advance = (ms: number) => {
    time += ms;
  };
  const start = (withStore = true, withNotes = false) =>
    createSpontaneous({
      bus,
      regulation,
      capStatus,
      queueIdle,
      presence,
      voicePlaying,
      inCall,
      activity,
      judge,
      ownTurn,
      ...(withStore ? { store } : {}),
      ...(withNotes ? { notes } : {}),
      logger,
      now: () => time,
    });
  const accept = (origin: EventMap['turn:accepted']['origin']) =>
    bus.emit('turn:accepted', { origin, turnId: 'aceptado', userId: 'dueño' });
  return {
    bus,
    start,
    advance,
    accept,
    store,
    ownTurn,
    judge,
    notes,
    presence,
    voicePlaying,
    inCall,
    activity,
    queueIdle,
    capStatus,
    regulation,
    warn,
    debug,
  };
}

describe('check', () => {
  it.each([
    ['regulator', ({ regulation }) => regulation.mockReturnValue(regulate('off', { kinds: {} }))],
    ['cap', ({ capStatus }) => capStatus.mockReturnValue('reached')],
    ['cap-unknown', ({ capStatus }) => capStatus.mockReturnValue('unknown')],
    ['busy', ({ queueIdle }) => queueIdle.mockReturnValue(false)],
    ['composing', ({ presence }) => presence.mockReturnValue({ ...present, composing: true })],
    ['call', ({ inCall }) => inCall.mockReturnValue(true)],
    ['activity', ({ activity }) => activity.mockReturnValue('gaming')],
    [undefined, () => undefined],
  ] satisfies [SpontaneousSkip | undefined, (deps: ReturnType<typeof setup>) => void][])(
    'devuelve %s sin llamar al juicio ni al turno, escribir o registrar',
    (reason, change) => {
      const deps = setup();
      change(deps);
      const spontaneous = deps.start();
      expect(spontaneous.check('silence')).toBe(reason);
      expect(deps.judge.ask).not.toHaveBeenCalled();
      expect(deps.ownTurn).not.toHaveBeenCalled();
      expect(deps.store.recordAttemptEnd).not.toHaveBeenCalled();
      expect(deps.store.setUnanswered).not.toHaveBeenCalled();
      expect(deps.debug).not.toHaveBeenCalled();
    },
  );

  it('comprueba el regulador, el tope y la cola antes de las reglas de presencia', () => {
    const { start, regulation, capStatus, queueIdle, voicePlaying } = setup();
    const spontaneous = start();
    regulation.mockReturnValueOnce(regulate('off', { kinds: {} }));
    capStatus.mockReturnValue('unknown');
    queueIdle.mockReturnValue(false);
    voicePlaying.mockReturnValue(true);
    expect(spontaneous.check('greeting')).toBe('regulator');
    expect(capStatus).not.toHaveBeenCalled();
    expect(spontaneous.check('greeting')).toBe('cap-unknown');
    expect(queueIdle).not.toHaveBeenCalled();
    capStatus.mockReturnValue('under');
    expect(spontaneous.check('greeting')).toBe('busy');
    expect(voicePlaying).not.toHaveBeenCalled();
    queueIdle.mockReturnValue(true);
    expect(spontaneous.check('greeting')).toBe('voice');
  });
});

describe('attempt', () => {
  it('abre un saludo sin juicio y guarda el final y la cuenta', async () => {
    const { start, advance, judge, ownTurn, store, debug } = setup();
    const spontaneous = start();
    const attempt = spontaneous.attempt('greeting');
    advance(50);
    await expect(attempt).resolves.toEqual(replied);
    expect(judge.ask).not.toHaveBeenCalled();
    expect(ownTurn).toHaveBeenCalledTimes(1);
    expect(ownTurn).toHaveBeenCalledWith('greeting');
    expect(store.recordAttemptEnd).toHaveBeenCalledTimes(1);
    expect(store.recordAttemptEnd).toHaveBeenCalledWith(startTime + 50);
    expect(store.setUnanswered).toHaveBeenCalledWith(1);
    expect(spontaneous.pacing()).toEqual({ lastAttemptEndedAt: startTime + 50, unanswered: 1 });
    expect(debug).toHaveBeenCalledWith(expect.any(String), {
      kind: 'greeting',
      turnId: 'propio',
      outcome: 'replied',
      unanswered: 1,
    });
  });

  it('descarta el saludo si el dueño tiene un mensaje a medias', async () => {
    const { start, ownTurn, judge, presence, store, debug } = setup();
    presence.mockReturnValue({ ...present, composing: true });
    await expect(start().attempt('greeting')).resolves.toEqual({
      opened: false,
      reason: 'composing',
    });
    expect(judge.ask).not.toHaveBeenCalled();
    expect(ownTurn).not.toHaveBeenCalled();
    expect(store.recordAttemptEnd).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(expect.any(String), {
      kind: 'greeting',
      reason: 'composing',
    });
  });

  it.each([true, false])('consulta el silencio y actúa si el veredicto es %s', async (yes) => {
    const { start, ownTurn, judge, store } = setup();
    judge.ask.mockResolvedValue(yes);
    const spontaneous = start();
    await expect(spontaneous.attempt('silence')).resolves.toEqual(
      yes ? replied : { opened: false, reason: 'judge' },
    );
    expect(judge.ask).toHaveBeenCalledTimes(1);
    expect(judge.ask).toHaveBeenCalledWith('silence');
    expect(ownTurn).toHaveBeenCalledTimes(yes ? 1 : 0);
    expect(store.recordAttemptEnd).toHaveBeenCalledTimes(1);
    expect(store.recordAttemptEnd).toHaveBeenCalledWith(startTime);
    expect(spontaneous.check('silence')).toBe('interval');
  });

  it('vuelve a comprobar la presencia al acabar el juicio', async () => {
    const { start, judge, presence, ownTurn, store } = setup();
    const verdict = deferred<boolean>();
    judge.ask.mockReturnValue(verdict.promise);
    const attempt = start().attempt('silence');
    presence.mockReturnValue({ ...present, composing: true });
    verdict.resolve(true);
    await expect(attempt).resolves.toEqual({ opened: false, reason: 'composing' });
    expect(ownTurn).not.toHaveBeenCalled();
    expect(store.recordAttemptEnd).toHaveBeenCalledWith(startTime);
  });

  it('descarta el silencio si el dueño dice algo mientras se espera el juicio', async () => {
    const { start, judge, ownTurn, accept, store } = setup();
    const verdict = deferred<boolean>();
    judge.ask.mockReturnValue(verdict.promise);
    const spontaneous = start();
    const attempt = spontaneous.attempt('silence');
    await accept('user');
    verdict.resolve(true);
    await expect(attempt).resolves.toEqual({ opened: false, reason: 'stale' });
    expect(ownTurn).not.toHaveBeenCalled();
    expect(store.recordAttemptEnd).toHaveBeenCalledWith(startTime);
    expect(store.setUnanswered).not.toHaveBeenCalled();
  });

  it.each(['greeting', 'silence'] as const)(
    'si el turno no abre, conserva el motivo para %s',
    async (kind) => {
      const { start, ownTurn, store } = setup();
      const skip = { opened: false, reason: 'busy' } satisfies OwnTurnResult;
      ownTurn.mockResolvedValue(skip);
      await expect(start().attempt(kind)).resolves.toEqual(skip);
      expect(store.recordAttemptEnd).toHaveBeenCalledTimes(kind === 'silence' ? 1 : 0);
      expect(store.setUnanswered).not.toHaveBeenCalled();
    },
  );

  it.each(['silent', 'failed', 'cancelled'] satisfies TurnOutcome[])(
    'anota el final de %s sin incrementar la cuenta',
    async (outcome) => {
      const { start, ownTurn, store } = setup();
      store.getPacing.mockReturnValue({ unanswered: 1 });
      ownTurn.mockResolvedValue({ ...replied, outcome });
      const spontaneous = start();
      await expect(spontaneous.attempt('greeting')).resolves.toEqual({ ...replied, outcome });
      expect(store.recordAttemptEnd).toHaveBeenCalledWith(startTime);
      expect(store.setUnanswered).not.toHaveBeenCalled();
      expect(spontaneous.pacing().unanswered).toBe(1);
    },
  );

  it.each(['greeting', 'silence'] as const)(
    'avisa y se recupera si el turno de %s rechaza',
    async (kind) => {
      const { start, ownTurn, store, warn, advance } = setup();
      const err = new Error('fallo inesperado en el turno');
      ownTurn.mockRejectedValueOnce(err);
      const spontaneous = start();
      await expect(spontaneous.attempt(kind)).resolves.toEqual({ opened: false, reason: 'busy' });
      expect(warn).toHaveBeenCalledWith(expect.any(String), { err, kind });
      expect(store.recordAttemptEnd).toHaveBeenCalledTimes(kind === 'silence' ? 1 : 0);
      advance(hour);
      await expect(spontaneous.attempt(kind)).resolves.toEqual(replied);
    },
  );

  it('avisa, cuenta el intento y libera la reserva si el juicio rechaza', async () => {
    const { start, judge, store, warn } = setup();
    const err = new Error('fallo inesperado en el juicio');
    judge.ask.mockRejectedValueOnce(err);
    const spontaneous = start();
    await expect(spontaneous.attempt('silence')).resolves.toEqual({
      opened: false,
      reason: 'busy',
    });
    expect(warn).toHaveBeenCalledWith(expect.any(String), { err, kind: 'silence' });
    expect(store.recordAttemptEnd).toHaveBeenCalledWith(startTime);
    expect(spontaneous.check('silence')).toBe('interval');
  });

  it('reserva el intento durante el juicio y el turno propio', async () => {
    const { start, judge, ownTurn, store } = setup();
    const verdict = deferred<boolean>();
    const turn = deferred<OwnTurnResult>();
    judge.ask.mockReturnValue(verdict.promise);
    ownTurn.mockReturnValue(turn.promise);
    const spontaneous = start();
    const attempt = spontaneous.attempt('silence');
    const running = { opened: false, reason: 'running' };
    expect(spontaneous.check('greeting')).toBe('running');
    await expect(spontaneous.attempt('greeting')).resolves.toEqual(running);
    verdict.resolve(true);
    await verdict.promise;
    expect(ownTurn).toHaveBeenCalledTimes(1);
    await expect(spontaneous.attempt('silence')).resolves.toEqual(running);
    expect(judge.ask).toHaveBeenCalledTimes(1);
    expect(store.recordAttemptEnd).not.toHaveBeenCalled();
    turn.resolve(replied);
    await expect(attempt).resolves.toEqual(replied);
  });
});

describe('intento por un apunte', () => {
  it.each([false, true])(
    'conserva el juicio del silencio cuando no hay apunte (selector: %s)',
    async (withNotes) => {
      const { start, notes, judge, ownTurn } = setup();
      notes.pick.mockReturnValue(undefined);
      await expect(start(true, withNotes).attempt('silence')).resolves.toEqual(replied);
      expect(notes.pick).toHaveBeenCalledTimes(withNotes ? 1 : 0);
      expect(judge.ask.mock.calls).toEqual([['silence']]);
      expect(judge.verdict).not.toHaveBeenCalled();
      expect(ownTurn.mock.calls).toEqual([['silence']]);
    },
  );

  it('elige con los tipos del regulador y abre el turno con el apunte refrescado', async () => {
    const { start, notes, judge, ownTurn, regulation } = setup();
    const fresh = { ...note, text: 'Ya probó la voz nueva, falta comentarla' };
    const before = regulation();
    const after = { ...before, kinds: new Set(['greeting', 'topic'] as const) };
    notes.refresh.mockReturnValue(fresh);
    judge.verdict.mockImplementationOnce(() => {
      regulation.mockReturnValue(after);
      return Promise.resolve('yes');
    });

    await expect(start(true, true).attempt('greeting')).resolves.toEqual(replied);
    expect(notes.pick.mock.calls).toEqual([[before.kinds]]);
    expect(judge.verdict.mock.calls).toEqual([[{ occasion: 'greeting', note }]]);
    expect(notes.refresh.mock.calls).toEqual([[note, after.kinds]]);
    expect(ownTurn.mock.calls).toEqual([[{ occasion: 'greeting', note: fresh }]]);
    expect(judge.ask).not.toHaveBeenCalled();
    expect(notes.defer).not.toHaveBeenCalled();
  });

  it('aplaza el apunte rechazado y consume la ocasión', async () => {
    const { start, notes, judge, ownTurn, store } = setup();
    judge.verdict.mockResolvedValue('no');
    const spontaneous = start(true, true);

    await expect(spontaneous.attempt('greeting')).resolves.toEqual({
      opened: false,
      reason: 'judge',
    });
    expect(notes.defer.mock.calls).toEqual([[note]]);
    expect(notes.refresh).not.toHaveBeenCalled();
    expect(ownTurn).not.toHaveBeenCalled();
    expect(store.recordAttemptEnd.mock.calls).toEqual([[startTime]]);
    expect(spontaneous.check('greeting')).toBe('interval');
  });

  it.each(['greeting', 'return', 'silence'] as const)(
    'si el juicio no está disponible en %s, conserva las reglas de la ocasión',
    async (occasion) => {
      const { start, notes, judge, ownTurn, store } = setup();
      judge.verdict.mockResolvedValue('unavailable');
      await expect(start(true, true).attempt(occasion)).resolves.toEqual(
        occasion === 'silence' ? { opened: false, reason: 'judge' } : replied,
      );
      expect(judge.verdict.mock.calls).toEqual([[{ occasion, note }]]);
      expect(judge.ask).not.toHaveBeenCalled();
      expect(notes.refresh).not.toHaveBeenCalled();
      expect(notes.defer).not.toHaveBeenCalled();
      expect(store.recordAttemptEnd.mock.calls).toEqual([[startTime]]);
      if (occasion === 'silence') expect(ownTurn).not.toHaveBeenCalled();
      else expect(ownTurn.mock.calls).toEqual([[occasion]]);
    },
  );

  it('descarta el apunte si deja de tocarle al refrescarlo', async () => {
    const { start, notes, ownTurn } = setup();
    notes.refresh.mockReturnValue(undefined);

    await expect(start(true, true).attempt('greeting')).resolves.toEqual({
      opened: false,
      reason: 'stale',
    });
    expect(ownTurn).not.toHaveBeenCalled();
    expect(notes.defer).not.toHaveBeenCalled();
  });

  it.each(['yes', 'unavailable'] as const)(
    'descarta el intento si el dueño habla antes del veredicto %s',
    async (verdict) => {
      const { start, notes, judge, ownTurn, accept, store } = setup();
      const pending = deferred<JudgeVerdict>();
      judge.verdict.mockReturnValue(pending.promise);
      const attempt = start(true, true).attempt('greeting');
      await accept('user');
      pending.resolve(verdict);

      await expect(attempt).resolves.toEqual({ opened: false, reason: 'stale' });
      expect(notes.refresh).not.toHaveBeenCalled();
      expect(notes.defer).not.toHaveBeenCalled();
      expect(ownTurn).not.toHaveBeenCalled();
      expect(store.recordAttemptEnd.mock.calls).toEqual([[startTime]]);
    },
  );

  it('vuelve a comprobar las reglas de la ocasión tras el juicio', async () => {
    const { start, notes, judge, presence, ownTurn } = setup();
    const pending = deferred<JudgeVerdict>();
    judge.verdict.mockReturnValue(pending.promise);
    const attempt = start(true, true).attempt('greeting');
    presence.mockReturnValue({ ...present, composing: true });
    pending.resolve('yes');

    await expect(attempt).resolves.toEqual({ opened: false, reason: 'composing' });
    expect(notes.refresh).not.toHaveBeenCalled();
    expect(ownTurn).not.toHaveBeenCalled();
  });

  it.each(['silent', 'replied', 'failed', 'cancelled'] as const)(
    'solo aplaza el apunte si el turno acaba en silencio (%s)',
    async (outcome) => {
      const { start, notes, ownTurn } = setup();
      const fresh = { ...note, text: 'Probar la voz nueva mañana' };
      notes.refresh.mockReturnValue(fresh);
      ownTurn.mockResolvedValue({ ...replied, outcome });

      await expect(start(true, true).attempt('greeting')).resolves.toEqual({ ...replied, outcome });
      if (outcome === 'silent') expect(notes.defer.mock.calls).toEqual([[fresh]]);
      else expect(notes.defer).not.toHaveBeenCalled();
    },
  );
});

describe('propuestas (IN-9)', () => {
  it.each([true, false])(
    'consulta el juicio antes de opinar y actúa si el veredicto es %s',
    async (yes) => {
      const { start, ownTurn, judge, notes, store } = setup();
      judge.ask.mockResolvedValue(yes);
      const spontaneous = start(true, true);
      await expect(spontaneous.attempt('opinion')).resolves.toEqual(
        yes ? replied : { opened: false, reason: 'judge' },
      );
      expect(judge.ask.mock.calls).toEqual([['opinion']]);
      expect(judge.verdict).not.toHaveBeenCalled();
      expect(notes.pick).not.toHaveBeenCalled();
      expect(ownTurn.mock.calls).toEqual(yes ? [['opinion']] : []);
      expect(store.recordAttemptEnd.mock.calls).toEqual([[startTime]]);
    },
  );

  it('vuelve a mirar las reglas cuando el juicio da paso a opinar', async () => {
    const { start, ownTurn, judge, presence, store } = setup();
    judge.ask.mockImplementationOnce(() => {
      presence.mockReturnValue({ ...present, composing: true });
      return Promise.resolve(true);
    });
    await expect(start().attempt('opinion')).resolves.toEqual({
      opened: false,
      reason: 'composing',
    });
    expect(ownTurn).not.toHaveBeenCalled();
    expect(store.recordAttemptEnd.mock.calls).toEqual([[startTime]]);
  });

  it('descarta la opinión si el dueño dice algo mientras se espera el juicio', async () => {
    const { start, accept, ownTurn, judge } = setup();
    judge.ask.mockImplementationOnce(async () => {
      await accept('user');
      return true;
    });
    await expect(start().attempt('opinion')).resolves.toEqual({ opened: false, reason: 'stale' });
    expect(ownTurn).not.toHaveBeenCalled();
  });

  it.each(['break', 'improve'] as const)(
    'propone %s sin juicio y sin sacar ningún apunte',
    async (kind) => {
      const { start, ownTurn, judge, notes, store } = setup();
      const spontaneous = start(true, true);
      await expect(spontaneous.attempt(kind)).resolves.toEqual(replied);
      expect(judge.ask).not.toHaveBeenCalled();
      expect(judge.verdict).not.toHaveBeenCalled();
      expect(notes.pick).not.toHaveBeenCalled();
      expect(ownTurn.mock.calls).toEqual([[kind]]);
      expect(store.setUnanswered).toHaveBeenCalledWith(1);
      expect(spontaneous.check(kind)).toBe('interval');
    },
  );

  it.each(['opinion', 'break', 'improve'] as const)(
    'no intenta %s si su interruptor está apagado',
    async (kind) => {
      const { start, regulation, ownTurn, judge } = setup();
      regulation.mockReturnValue(regulate('normal', { kinds: { [kind]: false } }));
      const spontaneous = start();
      expect(spontaneous.check(kind)).toBe('regulator');
      await expect(spontaneous.attempt(kind)).resolves.toEqual({
        opened: false,
        reason: 'regulator',
      });
      expect(judge.ask).not.toHaveBeenCalled();
      expect(ownTurn).not.toHaveBeenCalled();
    },
  );
});

describe('pacing', () => {
  it('solo pone la cuenta a cero con un turno del dueño y si hace falta', async () => {
    const { start, accept, store } = setup();
    store.getPacing.mockReturnValue({ unanswered: 2 });
    const spontaneous = start();
    await accept('shiro');
    await accept('system');
    expect(spontaneous.pacing().unanswered).toBe(2);
    expect(store.setUnanswered).not.toHaveBeenCalled();
    await accept('user');
    await accept('user');
    expect(spontaneous.pacing().unanswered).toBe(0);
    expect(store.setUnanswered).toHaveBeenCalledTimes(1);
    expect(store.setUnanswered).toHaveBeenCalledWith(0);
  });

  it('ignora un turno aceptado sin forma, que puede mandar un cliente', async () => {
    const { start, store, bus } = setup();
    store.getPacing.mockReturnValue({ unanswered: 2 });
    const spontaneous = start();
    await bus.emit('turn:accepted', undefined as unknown as EventMap['turn:accepted']);
    expect(spontaneous.pacing().unanswered).toBe(2);
    expect(store.setUnanswered).not.toHaveBeenCalled();
  });

  it('no suma si el dueño habla durante el turno propio, aunque la cuenta ya esté a cero', async () => {
    const { start, ownTurn, accept, store } = setup();
    const turn = deferred<OwnTurnResult>();
    ownTurn.mockReturnValue(turn.promise);
    const spontaneous = start();
    const attempt = spontaneous.attempt('greeting');
    await accept('user');
    turn.resolve(replied);
    await expect(attempt).resolves.toEqual(replied);
    expect(spontaneous.pacing().unanswered).toBe(0);
    expect(store.setUnanswered).not.toHaveBeenCalled();
  });

  it('duplica el intervalo con cada saludo entregado y para tras el tercero hasta que el dueño hable', async () => {
    const { start, advance, accept, ownTurn } = setup();
    const spontaneous = start();
    for (const hours of [0, 2, 4]) {
      if (hours > 0) {
        advance(hours * hour - 1);
        expect(spontaneous.check('greeting')).toBe('interval');
        advance(1);
      }
      await expect(spontaneous.attempt('greeting')).resolves.toEqual(replied);
    }
    advance(8 * hour);
    await expect(spontaneous.attempt('greeting')).resolves.toEqual({
      opened: false,
      reason: 'insisting',
    });
    expect(ownTurn).toHaveBeenCalledTimes(3);
    await accept('user');
    await expect(spontaneous.attempt('greeting')).resolves.toEqual(replied);
  });

  it('recupera el ritmo guardado y devuelve una copia', () => {
    const { start, store } = setup();
    const saved = { lastAttemptEndedAt: startTime - hour, unanswered: 2 };
    store.getPacing.mockReturnValue(saved);
    const spontaneous = start();
    const pacing = spontaneous.pacing();
    expect(pacing).toEqual(saved);
    pacing.unanswered = 0;
    expect(spontaneous.pacing()).toEqual(saved);
    expect(spontaneous.check('greeting')).toBe('interval');
  });

  it('avisa y arranca con la cuenta a cero si falla la lectura', () => {
    const { start, store, warn } = setup();
    const err = new Error('falló la lectura');
    store.getPacing.mockImplementation(() => {
      throw err;
    });
    expect(start().pacing()).toEqual({ unanswered: 0 });
    expect(warn).toHaveBeenCalledWith(expect.any(String), { err });
  });

  it('avisa y conserva las cuentas en memoria si fallan las escrituras', async () => {
    const { start, store, warn, accept } = setup();
    const endError = new Error('falló la marca de tiempo');
    const countError = new Error('falló la cuenta');
    store.recordAttemptEnd.mockImplementation(() => {
      throw endError;
    });
    store.setUnanswered.mockImplementation(() => {
      throw countError;
    });
    const spontaneous = start();
    await expect(spontaneous.attempt('greeting')).resolves.toEqual(replied);
    expect(spontaneous.pacing()).toEqual({ lastAttemptEndedAt: startTime, unanswered: 1 });
    expect(warn).toHaveBeenCalledWith(expect.any(String), { err: endError });
    expect(warn).toHaveBeenCalledWith(expect.any(String), { err: countError });
    await accept('user');
    expect(spontaneous.pacing().unanswered).toBe(0);
  });

  it('sin almacén lleva las cuentas en memoria', async () => {
    const { start, accept, store, warn } = setup();
    const spontaneous = start(false);
    await expect(spontaneous.attempt('greeting')).resolves.toEqual(replied);
    expect(spontaneous.pacing()).toEqual({ lastAttemptEndedAt: startTime, unanswered: 1 });
    await accept('user');
    expect(spontaneous.pacing()).toEqual({ lastAttemptEndedAt: startTime, unanswered: 0 });
    expect(store.getPacing).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('dispose deja de escuchar al dueño y el juicio sigue en manos de quien lo creó', async () => {
    const { start, accept, store, judge } = setup();
    store.getPacing.mockReturnValue({ unanswered: 2 });
    const spontaneous = start();
    spontaneous.dispose();
    await accept('user');
    expect(spontaneous.pacing().unanswered).toBe(2);
    expect(store.setUnanswered).not.toHaveBeenCalled();
    expect(judge.dispose).not.toHaveBeenCalled();
  });
});
