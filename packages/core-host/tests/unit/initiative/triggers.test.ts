import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import { describe, expect, it, vi } from 'vitest';
import { regulate, type Regulation } from '../../../src/initiative/regulator.js';
import { createTriggers, type TriggersOptions } from '../../../src/initiative/triggers.js';

const minute = 60_000;

function setup() {
  const logger = new Logger('error');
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
    logger,
    now,
  });

  return {
    bus,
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

  expect(now).not.toHaveBeenCalled();
  expect(attempt).not.toHaveBeenCalled();
});
