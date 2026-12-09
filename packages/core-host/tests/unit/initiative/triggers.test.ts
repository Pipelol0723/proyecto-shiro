import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import { describe, expect, it, vi } from 'vitest';
import { regulate, type Regulation } from '../../../src/initiative/regulator.js';
import { createTriggers, type TriggersOptions } from '../../../src/initiative/triggers.js';

const minute = 60_000;

function setup() {
  const logger = new Logger('error');
  const busLogger = logger.child({ module: 'EventBus' });
  const busError = vi.spyOn(busLogger, 'error');
  vi.spyOn(logger, 'child').mockReturnValueOnce(busLogger);
  const bus = new EventBus<EventMap>({ logger });
  let time = 0;
  let clients = 0;
  let visible = false;
  let regulation: Regulation = regulate('normal', { kinds: {} });
  const now = vi.fn(() => time);
  const spontaneous = {
    check: vi.fn<TriggersOptions['spontaneous']['check']>().mockReturnValue(undefined),
    attempt: vi
      .fn<TriggersOptions['spontaneous']['attempt']>()
      .mockResolvedValue({ opened: true, turnId: 'propio', outcome: 'replied' }),
    pacing: vi.fn(() => ({ unanswered: 0 })),
  };
  const triggers = createTriggers({
    bus,
    presence: () => ({
      connected: clients > 0,
      inFront: clients > 0 && visible,
      muted: false,
      composing: false,
    }),
    clientCount: () => clients,
    regulation: () => regulation,
    spontaneous,
    returnAfterMs: 30 * minute,
    greetingAfterMs: 240 * minute,
    opinionAfterMs: 10 * minute,
    breakAfterMs: 120 * minute,
    breakRestMs: 5 * minute,
    improveAfterFailures: 3,
    logger,
    now,
  });

  return {
    bus,
    busError,
    triggers,
    now,
    ...spontaneous,
    connect() {
      clients = 1;
      visible = false;
      triggers.clientConnected();
    },
    disconnect() {
      clients = 0;
    },
    setVisible(value: boolean) {
      visible = value;
    },
    setRegulation(value: Regulation) {
      regulation = value;
    },
    tickAfter(minutes: number) {
      time += minutes * minute;
      triggers.tick();
    },
  };
}

function setupInFront(kinds: Parameters<typeof regulate>[1]['kinds'] = {}) {
  const fixture = setup();
  fixture.setRegulation(regulate('normal', { kinds: { silence: false, ...kinds } }));
  fixture.connect();
  fixture.setVisible(true);
  fixture.tickAfter(0);
  fixture.attempt.mockClear();
  return fixture;
}

const ownerTurn = { turnId: 'turno', origin: 'user', userId: 'dueño' } as const;

async function reply(bus: ReturnType<typeof setup>['bus']) {
  await bus.emit('turn:accepted', ownerTurn);
  await bus.emit('turn:ended', { ...ownerTurn, outcome: 'replied' });
}

function fail(bus: ReturnType<typeof setup>['bus'], turnId: string) {
  return bus.emit('llm:failed', { reason: 'unknown', tier: 'local', userId: 'dueño', turnId });
}

describe('saludo', () => {
  it('espera al primer tic con el dueño delante y solo saluda una vez', () => {
    const { attempt, connect, setVisible, tickAfter } = setup();
    tickAfter(0);
    expect(attempt).not.toHaveBeenCalled();
    connect();
    tickAfter(1);
    expect(attempt).not.toHaveBeenCalled();

    setVisible(true);
    tickAfter(0);
    tickAfter(1);
    tickAfter(1);
    expect(attempt.mock.calls).toEqual([['greeting']]);
  });

  it('no saluda tras reconectar a los cinco minutos', () => {
    const { attempt, connect, disconnect, setVisible, tickAfter } = setup();
    connect();
    setVisible(true);
    tickAfter(0);
    disconnect();
    tickAfter(5);
    connect();
    setVisible(true);
    tickAfter(0);

    expect(attempt.mock.calls).toEqual([['greeting']]);
  });

  it('vuelve a saludar a los 240 minutos desde el último tic con cliente', () => {
    const { attempt, connect, disconnect, setVisible, setRegulation, tickAfter } = setup();
    setRegulation(regulate('normal', { kinds: { silence: false } }));
    connect();
    setVisible(true);
    tickAfter(0);
    setVisible(false);
    tickAfter(239);
    disconnect();
    tickAfter(5);
    connect();
    setVisible(true);
    tickAfter(0);
    expect(attempt.mock.calls).toEqual([['greeting'], ['return']]);

    disconnect();
    tickAfter(240);
    connect();
    setVisible(true);
    tickAfter(0);
    tickAfter(1);
    expect(attempt.mock.calls).toEqual([['greeting'], ['return'], ['greeting']]);
  });
});

describe('vuelta', () => {
  it('dispara una sola vez al volver tras 30 minutos con la ventana oculta', () => {
    const { attempt, connect, setVisible, tickAfter } = setup();
    connect();
    setVisible(true);
    tickAfter(0);
    setVisible(false);
    tickAfter(29);
    setVisible(true);
    tickAfter(0);
    expect(attempt.mock.calls).toEqual([['greeting']]);

    setVisible(false);
    tickAfter(30);
    setVisible(true);
    tickAfter(0);
    tickAfter(0);
    expect(attempt.mock.calls).toEqual([['greeting'], ['return']]);
  });

  it('dispara una vuelta tras 30 minutos sin conexión cuando el dueño vuelve a estar delante', () => {
    const { attempt, connect, disconnect, setVisible, tickAfter } = setup();
    connect();
    setVisible(true);
    tickAfter(0);
    disconnect();
    tickAfter(30);
    connect();
    tickAfter(0);
    expect(attempt.mock.calls).toEqual([['greeting']]);

    setVisible(true);
    tickAfter(0);
    expect(attempt.mock.calls).toEqual([['greeting'], ['return']]);
  });

  it('consume la vuelta si coincide con el saludo', () => {
    const { attempt, connect, disconnect, setVisible, setRegulation, tickAfter } = setup();
    setRegulation(regulate('normal', { kinds: { silence: false } }));
    connect();
    setVisible(true);
    tickAfter(0);
    disconnect();
    tickAfter(240);
    connect();
    setVisible(true);
    tickAfter(0);
    tickAfter(1);

    expect(attempt.mock.calls).toEqual([['greeting'], ['greeting']]);
  });

  it('cuenta como vuelta un salto largo entre tics con la ventana a la vista', () => {
    const { attempt, connect, setVisible, tickAfter } = setup();
    connect();
    setVisible(true);
    tickAfter(0);
    tickAfter(30);
    expect(attempt.mock.calls).toEqual([['greeting'], ['return']]);
  });
});

describe('silencio', () => {
  it('dispara a los 60 minutos de inactividad', () => {
    const { attempt, connect, setVisible, tickAfter } = setup();
    connect();
    setVisible(true);
    tickAfter(0);
    tickAfter(20);
    tickAfter(20);
    tickAfter(19);
    expect(attempt.mock.calls).toEqual([['greeting']]);

    tickAfter(1);
    expect(attempt.mock.calls).toEqual([['greeting'], ['silence']]);
  });

  it.each(['turn:accepted', 'turn:ended'] as const)('%s reinicia la cuenta', async (event) => {
    const { attempt, bus, connect, setVisible, tickAfter } = setup();
    connect();
    setVisible(true);
    tickAfter(0);
    tickAfter(20);
    tickAfter(20);
    const turn = {
      turnId: 'aviso',
      origin: 'system',
      userId: 'dueño',
    } satisfies EventMap['turn:accepted'];
    if (event === 'turn:accepted') await bus.emit(event, turn);
    else await bus.emit(event, { ...turn, outcome: 'replied' });

    tickAfter(20);
    tickAfter(20);
    tickAfter(19);
    expect(attempt.mock.calls).toEqual([['greeting']]);

    tickAfter(1);
    expect(attempt.mock.calls).toEqual([['greeting'], ['silence']]);
  });

  it('espera 120 minutos con un turno sin respuesta', () => {
    const { attempt, connect, pacing, setVisible, tickAfter } = setup();
    pacing.mockReturnValue({ unanswered: 1 });
    connect();
    setVisible(true);
    tickAfter(0);
    for (let i = 0; i < 5; i++) tickAfter(20);
    tickAfter(19);
    expect(attempt.mock.calls).toEqual([['greeting']]);

    tickAfter(1);
    expect(attempt.mock.calls).toEqual([['greeting'], ['silence']]);
  });

  it('omite el silencio si el regulador no lo admite', () => {
    const { attempt, check, connect, setRegulation, setVisible, tickAfter } = setup();
    setRegulation(regulate('normal', { kinds: { silence: false } }));
    connect();
    setVisible(true);
    tickAfter(0);
    for (let i = 0; i < 3; i++) tickAfter(20);

    expect(check).not.toHaveBeenCalled();
    expect(attempt.mock.calls).toEqual([['greeting']]);
  });

  it('omite el intento cuando check devuelve un motivo', () => {
    const { attempt, check, connect, setVisible, tickAfter } = setup();
    check.mockReturnValue('busy');
    connect();
    setVisible(true);
    tickAfter(0);
    for (let i = 0; i < 3; i++) tickAfter(20);

    expect(check.mock.calls).toEqual([['silence']]);
    expect(attempt.mock.calls).toEqual([['greeting']]);
  });

  it('no dispara con el dueño fuera, por mucho tiempo que pase', () => {
    const { attempt, check, connect, tickAfter } = setup();
    connect();
    tickAfter(240);
    expect(check).not.toHaveBeenCalled();
    expect(attempt).not.toHaveBeenCalled();
  });
});

describe('opinar', () => {
  it.each([
    ['opina una vez cuando se alcanza el umbral', undefined, [['opinion']]],
    ['descarta la pausa si una regla la bloquea', 'busy', []],
  ] as const)('%s', async (_name, reason, calls) => {
    const { attempt, bus, check, tickAfter } = setupInFront();
    await reply(bus);
    check.mockReturnValueOnce(reason);
    tickAfter(9);
    expect(attempt).not.toHaveBeenCalled();
    tickAfter(1);
    expect(attempt.mock.calls).toEqual(calls);
    tickAfter(1);
    expect(check.mock.calls).toEqual([['opinion']]);
    expect(attempt.mock.calls).toEqual(calls);
  });
  it.each([
    ['user', 'failed'],
    ['user', 'cancelled'],
    ['shiro', 'replied'],
    ['system', 'replied'],
  ] as const)('no arma la pausa con un turno %s que acaba en %s', async (origin, outcome) => {
    const { attempt, bus, tickAfter } = setupInFront();
    await bus.emit('turn:ended', { ...ownerTurn, origin, outcome });
    tickAfter(10);
    expect(attempt).not.toHaveBeenCalled();
  });

  it('desarma la pausa al aceptar otro turno y cuenta desde su respuesta', async () => {
    const { attempt, bus, tickAfter } = setupInFront();
    await reply(bus);
    tickAfter(9);
    const turn = { ...ownerTurn, turnId: 'otro' };
    await bus.emit('turn:accepted', turn);
    tickAfter(1);
    expect(attempt).not.toHaveBeenCalled();
    await bus.emit('turn:ended', { ...turn, outcome: 'replied' });
    tickAfter(9);
    expect(attempt).not.toHaveBeenCalled();
    tickAfter(1);
    expect(attempt.mock.calls).toEqual([['opinion']]);
  });

  it.each([
    [14, [['opinion']]],
    [20, []],
    [21, []],
  ])('evalúa la pausa al volver a los %i minutos', async (minutes, calls) => {
    const { attempt, bus, setVisible, tickAfter } = setupInFront();
    await reply(bus);
    setVisible(false);
    tickAfter(10);
    expect(attempt).not.toHaveBeenCalled();
    setVisible(true);
    tickAfter(minutes - 10);
    expect(attempt.mock.calls).toEqual(calls);
  });

  it('omite la consulta y el intento si el regulador desactiva opinar', async () => {
    const { attempt, bus, check, tickAfter } = setupInFront({ opinion: false });
    await reply(bus);
    tickAfter(10);
    expect(check).not.toHaveBeenCalled();
    expect(attempt).not.toHaveBeenCalled();
  });

  it('ignora un fin de turno sin forma', async () => {
    const { attempt, bus, busError, tickAfter } = setupInFront();
    await bus.emit('turn:ended', undefined as unknown as EventMap['turn:ended']);
    tickAfter(10);
    expect(busError).not.toHaveBeenCalled();
    expect(attempt).not.toHaveBeenCalled();
  });
});

describe('descanso', () => {
  function setupBreak(enabled = true) {
    const fixture = setupInFront({ opinion: false, break: enabled });
    return {
      ...fixture,
      tickUpTo116() {
        for (let elapsed = 4; elapsed <= 116; elapsed += 4) fixture.tickAfter(4);
      },
    };
  }

  it('propone un descanso cada 120 minutos seguidos', () => {
    const { attempt, tickAfter, tickUpTo116 } = setupBreak();
    for (let count = 0; count < 2; count++) {
      tickUpTo116();
      expect(attempt).toHaveBeenCalledTimes(count);
      tickAfter(4);
      expect(attempt).toHaveBeenCalledTimes(count + 1);
      expect(attempt).toHaveBeenLastCalledWith('break');
    }
  });

  it.each([
    [4, [['break']]],
    [5, []],
  ])('vuelve a mirar la cuenta tras una ausencia de %i minutos', (minutes, calls) => {
    const { attempt, setVisible, tickAfter, tickUpTo116 } = setupBreak();
    tickUpTo116();
    setVisible(false);
    tickAfter(minutes);
    setVisible(true);
    tickAfter(0);
    expect(attempt.mock.calls).toEqual(calls);
  });

  it('reinicia la cuenta si el reloj retrocede', () => {
    const { attempt, tickAfter, tickUpTo116 } = setupBreak();
    tickUpTo116();
    tickAfter(-1);
    tickAfter(4);
    tickAfter(4);
    expect(attempt).not.toHaveBeenCalled();
  });

  it.each([
    ['mantiene pendiente el descanso mientras una regla lo impide', true, [['break']]],
    ['omite el descanso si el regulador lo desactiva', false, []],
  ])('%s', (_name, enabled, calls) => {
    const { attempt, check, tickAfter, tickUpTo116 } = setupBreak(enabled);
    tickUpTo116();
    check.mockReturnValueOnce('busy');
    tickAfter(4);
    expect(attempt).not.toHaveBeenCalled();
    tickAfter(1);
    expect(attempt.mock.calls).toEqual(calls);
  });
});

describe('mejora propia', () => {
  it('propone una mejora una sola vez al tercer turno fallido', async () => {
    const { attempt, bus, tickAfter } = setupInFront();
    for (const id of ['a', 'b']) await fail(bus, id);
    tickAfter(1);
    expect(attempt).not.toHaveBeenCalled();
    await fail(bus, 'c');
    tickAfter(1);
    expect(attempt.mock.calls).toEqual([['improve']]);
    // El mismo turno falla después en local: no vuelve a contar.
    for (const id of ['c', 'd', 'e']) await fail(bus, id);
    tickAfter(1);
    expect(attempt).toHaveBeenCalledTimes(1);
    await fail(bus, 'f');
    tickAfter(1);
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['duplicado', { turnId: 'a' }],
    ['sin forma', undefined],
    ['con un turnId que no es texto', { turnId: 5 }],
  ])('ignora un fallo %s', async (_name, payload) => {
    const { attempt, bus, busError, tickAfter } = setupInFront();
    await fail(bus, 'a');
    await bus.emit('llm:failed', payload as unknown as EventMap['llm:failed']);
    await fail(bus, 'b');
    tickAfter(1);
    expect(busError).not.toHaveBeenCalled();
    expect(attempt).not.toHaveBeenCalled();
  });

  it('descarta los fallos de hace más de una hora', async () => {
    const { attempt, bus, tickAfter } = setupInFront();
    for (const id of ['a', 'b']) await fail(bus, id);
    tickAfter(61);
    await fail(bus, 'c');
    tickAfter(0);
    expect(attempt).not.toHaveBeenCalledWith('improve');
  });

  it('mantiene pendiente la mejora mientras una regla la impide', async () => {
    const { attempt, bus, check, tickAfter } = setupInFront();
    for (const id of ['a', 'b', 'c']) await fail(bus, id);
    check.mockReturnValueOnce('busy');
    tickAfter(1);
    expect(attempt).not.toHaveBeenCalled();
    tickAfter(1);
    expect(attempt.mock.calls).toEqual([['improve']]);
  });

  it('si coinciden, sale primero la mejora, después el descanso y después opinar', async () => {
    const { attempt, bus, tickAfter } = setupInFront();
    for (let elapsed = 4; elapsed <= 108; elapsed += 4) tickAfter(4);
    await reply(bus);
    for (const minutes of [4, 4]) tickAfter(minutes);
    for (const id of ['a', 'b', 'c']) await fail(bus, id);
    // A los 120 minutos tocan los tres a la vez: sale uno por vuelta.
    for (const minutes of [4, 1, 1]) tickAfter(minutes);
    expect(attempt.mock.calls).toEqual([['improve'], ['break'], ['opinion']]);
  });
});

it('mantiene las marcas al descartar disparos con la iniciativa apagada', () => {
  const { attempt, connect, setRegulation, setVisible, tickAfter } = setup();
  setRegulation(regulate('off', { kinds: {} }));
  attempt.mockResolvedValue({ opened: false, reason: 'regulator' });
  connect();
  setVisible(true);
  tickAfter(0);
  tickAfter(30);
  setRegulation(regulate('normal', { kinds: {} }));
  tickAfter(1);

  expect(attempt.mock.calls).toEqual([['greeting'], ['return']]);
});

it('no dispara cuando el reloj retrocede', () => {
  const { attempt, connect, disconnect, setVisible, tickAfter } = setup();
  connect();
  setVisible(true);
  tickAfter(0);
  disconnect();
  tickAfter(-240);
  connect();
  setVisible(true);
  tickAfter(0);

  expect(attempt.mock.calls).toEqual([['greeting']]);
});

it('deja de consultar el reloj y escuchar turnos al cerrar', async () => {
  const { attempt, bus, connect, now, triggers, setVisible, tickAfter } = setup();
  triggers.dispose();
  now.mockClear();
  connect();
  setVisible(true);
  tickAfter(240);
  const turn = {
    turnId: 'aviso',
    origin: 'system',
    userId: 'dueño',
  } satisfies EventMap['turn:accepted'];
  await bus.emit('turn:accepted', turn);
  await bus.emit('turn:ended', { ...turn, outcome: 'replied' });
  await fail(bus, 'fallido');

  expect(now).not.toHaveBeenCalled();
  expect(attempt).not.toHaveBeenCalled();
});
