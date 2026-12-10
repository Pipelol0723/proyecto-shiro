import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger, type ISense, type SenseFacts, type SenseSource } from '@proyecto-shiro/core';
import {
  createSenseHub,
  SENSE_MAX_BACKOFF_MS,
  SENSE_READ_TIMEOUT_MS,
  type SenseEntry,
  type SenseHub,
} from '../../../src/senses/sense-hub.js';

const cadence = 5_000;

class FakeSense implements ISense {
  readonly scope = 'private';
  nextFacts: SenseFacts = { active: true };
  startFails = false;
  readFails = false;
  readHangs = false;
  ignoresAbort = false;
  stopFails = false;
  stopHangs = false;
  finishRead?: () => void;

  constructor(
    readonly id = 'computer',
    readonly source: SenseSource = 'local',
    readonly facts: ISense['facts'] = { active: { type: 'boolean' } },
  ) {}

  readonly start = vi.fn((_signal: AbortSignal): Promise<void> => {
    if (this.startFails) throw new Error('Falló el arranque');
    return Promise.resolve();
  });

  readonly read = vi.fn(async (signal: AbortSignal): Promise<SenseFacts> => {
    if (this.readFails) throw new Error('Falló la lectura');
    if (!this.readHangs) return this.nextFacts;
    return new Promise((resolve, reject) => {
      const abort = (): void => reject(new Error('Se abortó la lectura'));
      if (!this.ignoresAbort) signal.addEventListener('abort', abort, { once: true });
      this.finishRead = () => {
        signal.removeEventListener('abort', abort);
        resolve(this.nextFacts);
      };
    });
  });

  readonly stop = vi.fn(async (): Promise<void> => {
    if (this.stopFails) throw new Error('Falló la parada');
    if (this.stopHangs) {
      await new Promise<void>(() => {
        // Simula una parada que nunca contesta.
      });
    }
  });
}

function entry(sense: ISense, everyMs = cadence, inContext = true): SenseEntry {
  return { sense, everyMs, inContext };
}

describe('createSenseHub', () => {
  let logger: Logger;
  let hubs: SenseHub[];

  function makeHub(...senses: SenseEntry[]): SenseHub {
    const hub = createSenseHub({ senses, logger });
    hubs.push(hub);
    return hub;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    logger = new Logger('error');
    hubs = [];
  });

  afterEach(async () => {
    const disposing = Promise.all(hubs.map((hub) => hub.dispose()));
    await vi.advanceTimersByTimeAsync(5_000);
    await disposing;
    vi.useRealTimers();
  });

  it('rechaza un dato de texto declarado', () => {
    const sense = new FakeSense('music', 'local', { title: { type: 'text' } });
    expect(() => makeHub(entry(sense))).toThrow(/music.*datos de texto/);
  });

  it('rechaza dos sentidos con el mismo identificador', () => {
    expect(() => makeHub(entry(new FakeSense()), entry(new FakeSense()))).toThrow(
      /computer.*repetido/,
    );
  });

  it('exige un mínimo de 5 segundos en local y 60 segundos en red', () => {
    const local = new FakeSense();
    const network = new FakeSense('music', 'network');
    expect(() => makeHub(entry(local, 4_999))).toThrow(/computer.*5000 ms/);
    expect(() => makeHub(entry(network, 59_999))).toThrow(/music.*60000 ms/);
    expect(
      makeHub(entry(network, 60_000), entry(local))
        .all()
        .map(({ id }) => id),
    ).toEqual(['music', 'computer']);
  });

  it('rechaza cadencias no finitas', () => {
    for (const everyMs of [NaN, Infinity, -Infinity]) {
      expect(() => makeHub(entry(new FakeSense(), everyMs))).toThrow(/computer.*finita/);
    }
  });

  it('rechaza los valores añadidos a un enum después de crear el hub', async () => {
    const values = ['work'];
    const sense = new FakeSense('computer', 'local', { activity: { type: 'enum', values } });
    const hub = makeHub(entry(sense));
    values.push('call');
    sense.nextFacts = { activity: 'call' };
    hub.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.get(sense.id)).toMatchObject({ status: 'failing' });
    expect(hub.get(sense.id)).not.toHaveProperty('facts');
  });

  it('empieza en unknown y sin datos hasta que termina la primera lectura', async () => {
    const sense = new FakeSense();
    sense.readHangs = true;
    const hub = makeHub(entry(sense, cadence, false));
    const initial = {
      id: sense.id,
      source: 'local',
      scope: 'private',
      inContext: false,
      status: 'unknown',
    };
    expect(hub.get(sense.id)).toStrictEqual(initial);
    expect(sense.start).not.toHaveBeenCalled();
    hub.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(sense.read).toHaveBeenCalledOnce();
    expect(hub.get(sense.id)).toStrictEqual(initial);
  });

  it('lee enseguida y vuelve a leer justo al cumplirse la cadencia', async () => {
    const sense = new FakeSense();
    const hub = makeHub(entry(sense));
    hub.start();
    hub.start();
    expect(sense.start).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.get(sense.id)).toMatchObject({ status: 'ok', facts: { active: true } });
    await vi.advanceTimersByTimeAsync(cadence - 1);
    expect(sense.read).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(sense.read).toHaveBeenCalledTimes(2);
    expect(sense.start).toHaveBeenCalledOnce();
  });

  it.each([
    ['falta un dato', {}],
    ['sobra un dato', { active: true, extra: false }],
  ] as const)('pasa a failing y borra los datos cuando %s', async (_description, facts) => {
    const sense = new FakeSense();
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(0);
    sense.nextFacts = facts;
    await vi.advanceTimersByTimeAsync(cadence);
    expect(hub.get(sense.id)).toMatchObject({ status: 'failing' });
    expect(hub.get(sense.id)).not.toHaveProperty('facts');
  });

  it('borra los datos anteriores cuando la lectura lanza', async () => {
    const sense = new FakeSense();
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.get(sense.id)).toHaveProperty('facts');
    sense.readFails = true;
    await vi.advanceTimersByTimeAsync(cadence);
    expect(hub.get(sense.id)).toMatchObject({ status: 'failing' });
    expect(hub.get(sense.id)).not.toHaveProperty('facts');
  });

  it('duplica la espera por fallo consecutivo hasta el tope de 15 minutos', async () => {
    const sense = new FakeSense();
    sense.readFails = true;
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(SENSE_MAX_BACKOFF_MS).toBe(15 * 60_000);
    let calls = 1;
    for (const delay of [
      10_000,
      20_000,
      40_000,
      80_000,
      160_000,
      320_000,
      640_000,
      SENSE_MAX_BACKOFF_MS,
      SENSE_MAX_BACKOFF_MS,
    ]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sense.read).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(sense.read).toHaveBeenCalledTimes(++calls);
    }
  });

  it('un fallo no hace preguntar más seguido que la cadencia', async () => {
    const slowCadence = 20 * 60_000;
    const sense = new FakeSense();
    sense.readFails = true;
    const hub = makeHub(entry(sense, slowCadence));
    hub.start();
    await vi.advanceTimersByTimeAsync(SENSE_MAX_BACKOFF_MS);
    expect(sense.read).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(slowCadence - SENSE_MAX_BACKOFF_MS);
    expect(sense.read).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['no arrancó', (sense: FakeSense) => (sense.startFails = true)],
    ['falló al leer', (sense: FakeSense) => (sense.readFails = true)],
    ['no contestó a tiempo', (sense: FakeSense) => (sense.readHangs = true)],
    [
      'leyó algo que no encaja con lo que declara',
      (sense: FakeSense) => (sense.nextFacts = { active: 'sí' }),
    ],
  ])('dice con sus palabras por qué no contesta: %s', async (reason, breakIt) => {
    const sense = new FakeSense();
    breakIt(sense);
    const warn = vi.spyOn(logger, 'warn');
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(SENSE_READ_TIMEOUT_MS);
    expect(hub.get(sense.id)?.status).toBe('failing');
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('el sentido no contesta', { id: sense.id, reason });
  });

  it('vuelve a ok y reinicia la espera después de una lectura buena', async () => {
    const sense = new FakeSense();
    sense.readFails = true;
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(hub.get(sense.id)).toMatchObject({ status: 'failing' });
    sense.readFails = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(hub.get(sense.id)).toMatchObject({ status: 'ok', facts: { active: true } });
    sense.readFails = true;
    await vi.advanceTimersByTimeAsync(cadence - 1);
    expect(sense.read).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(sense.read).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sense.read).toHaveBeenCalledTimes(5);
  });

  it('aborta la señal y pasa a failing a los 10 segundos sin respuesta', async () => {
    const sense = new FakeSense();
    sense.readHangs = true;
    const hub = makeHub(entry(sense));
    hub.start();
    expect(SENSE_READ_TIMEOUT_MS).toBe(10_000);
    await vi.advanceTimersByTimeAsync(SENSE_READ_TIMEOUT_MS - 1);
    const signal = sense.read.mock.calls[0]?.[0];
    expect(signal?.aborted).toBe(false);
    expect(hub.get(sense.id)?.status).toBe('unknown');
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(true);
    expect(hub.get(sense.id)?.status).toBe('failing');
  });

  it('comparte el plazo de diez segundos entre el arranque y la lectura', async () => {
    const sense = new FakeSense();
    sense.start.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 8_000)));
    sense.readHangs = true;
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(sense.read.mock.calls[0]?.[0]).toBe(sense.start.mock.calls[0]?.[0]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(hub.get(sense.id)?.status).toBe('failing');
  });

  it('no vuelve a arrancar un sentido cuyo arranque acabó tarde, y espera a que acabe', async () => {
    const sense = new FakeSense();
    sense.start.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 30_000)));
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(sense.start.mock.calls[0]?.[0].aborted).toBe(true);
    expect(hub.get(sense.id)?.status).toBe('failing');
    expect(sense.start).toHaveBeenCalledOnce();
    expect(sense.read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(sense.start).toHaveBeenCalledOnce();
    expect(sense.read).toHaveBeenCalledOnce();
    expect(hub.get(sense.id)?.status).toBe('ok');
  });

  it('parte en tramos una cadencia que no cabe en un temporizador', async () => {
    const days = 24 * 60 * 60_000;
    const sense = new FakeSense();
    const hub = makeHub(entry(sense, 30 * days));
    hub.start();
    await vi.advanceTimersByTimeAsync(30 * days - 1);
    expect(sense.read).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(sense.read).toHaveBeenCalledTimes(2);
  });

  it('parar antes de empezar para los sentidos y no deja preguntar después', async () => {
    const sense = new FakeSense();
    const hub = makeHub(entry(sense));
    await hub.dispose();
    expect(sense.stop).toHaveBeenCalledOnce();
    hub.start();
    await vi.advanceTimersByTimeAsync(cadence);
    expect(sense.start).not.toHaveBeenCalled();
  });

  it('un oyente puede parar el hub dentro del aviso', async () => {
    const sense = new FakeSense();
    const hub = makeHub(entry(sense));
    const later = vi.fn();
    hub.onChange(() => {
      void hub.dispose();
    });
    hub.onChange(later);
    hub.start();
    await vi.advanceTimersByTimeAsync(SENSE_MAX_BACKOFF_MS);
    expect(later).not.toHaveBeenCalled();
    expect(sense.read).toHaveBeenCalledOnce();
    expect(sense.stop).toHaveBeenCalledOnce();
  });

  it('al parar espera a un arranque en curso antes de llamar a stop', async () => {
    const sense = new FakeSense();
    sense.start.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 300)));
    const hub = makeHub(entry(sense));
    hub.start();
    const disposal = hub.dispose();
    await vi.advanceTimersByTimeAsync(299);
    expect(sense.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(sense.stop).toHaveBeenCalledOnce();
    expect(sense.read).not.toHaveBeenCalled();
    await disposal;
  });

  it('al parar no espera más de un segundo a un arranque que no acaba', async () => {
    const sense = new FakeSense();
    sense.start.mockImplementationOnce(
      () =>
        new Promise<void>(() => {
          // Simula un arranque que nunca contesta.
        }),
    );
    const hub = makeHub(entry(sense));
    hub.start();
    const disposal = hub.dispose();
    await vi.advanceTimersByTimeAsync(999);
    expect(sense.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(sense.stop).toHaveBeenCalledOnce();
    await disposal;
  });

  it('espera a que termine una lectura que ignora la señal antes de volver a leer', async () => {
    const sense = new FakeSense();
    sense.readHangs = true;
    sense.ignoresAbort = true;
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(SENSE_READ_TIMEOUT_MS + 30_000);
    expect(hub.get(sense.id)?.status).toBe('failing');
    expect(sense.read).toHaveBeenCalledOnce();
    sense.readHangs = false;
    sense.finishRead?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(sense.read).toHaveBeenCalledTimes(2);
    expect(hub.get(sense.id)?.status).toBe('ok');
  });

  it('respeta la espera tras el fallo aunque la lectura pendiente termine antes', async () => {
    const sense = new FakeSense();
    sense.readHangs = true;
    sense.ignoresAbort = true;
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(SENSE_READ_TIMEOUT_MS);
    sense.readHangs = false;
    sense.finishRead?.();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(hub.get(sense.id)?.status).toBe('failing');
    expect(sense.read).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(sense.read).toHaveBeenCalledTimes(2);
  });

  it('reintenta el arranque si falla y espera a que arranque para leer', async () => {
    const sense = new FakeSense();
    sense.startFails = true;
    const hub = makeHub(entry(sense));
    hub.start();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(hub.get(sense.id)?.status).toBe('failing');
    expect(sense.start).toHaveBeenCalledOnce();
    expect(sense.read).not.toHaveBeenCalled();
    sense.startFails = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(sense.start).toHaveBeenCalledTimes(2);
    expect(sense.read).toHaveBeenCalledOnce();
  });

  it('avisa de los cambios, aísla a los oyentes que lanzan y permite darse de baja', async () => {
    const sense = new FakeSense();
    const hub = makeHub(entry(sense));
    const listenerError = new Error('Falló el oyente');
    const warn = vi.spyOn(logger, 'warn');
    const info = vi.spyOn(logger, 'info');
    const debug = vi.spyOn(logger, 'debug');
    const removeBad = hub.onChange(() => {
      throw listenerError;
    });
    const listener = vi.fn();
    const removeListener = hub.onChange(listener);
    hub.start();
    await vi.advanceTimersByTimeAsync(cadence);
    expect(listener).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('falló un oyente del sentido', { id: sense.id });
    expect(debug).toHaveBeenCalledWith(expect.any(String), { id: sense.id, error: listenerError });
    expect(info).toHaveBeenCalledOnce();
    expect(info).toHaveBeenCalledWith(expect.any(String), { id: sense.id });
    expect(debug).toHaveBeenCalledTimes(2);
    removeBad();
    sense.nextFacts = { active: false };
    await vi.advanceTimersByTimeAsync(cadence);
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ facts: { active: false } }),
    );
    sense.readFails = true;
    await vi.advanceTimersByTimeAsync(cadence);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failing' }));
    // El error de un sentido puede llevar lo que leyó: solo sale en depuración.
    expect(warn.mock.lastCall?.[1]).toStrictEqual({ id: sense.id, reason: 'falló al leer' });
    expect(debug.mock.lastCall?.[1]).toStrictEqual({
      id: sense.id,
      reason: 'falló al leer',
      error: new Error('Falló la lectura'),
    });
    removeListener();
    sense.readFails = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('mantiene el estado y la cadencia de un sentido cuando falla otro', async () => {
    const slow = new FakeSense();
    slow.readHangs = true;
    const fast = new FakeSense('music');
    const hub = makeHub(entry(slow), entry(fast));
    hub.start();
    await vi.advanceTimersByTimeAsync(SENSE_READ_TIMEOUT_MS - 1);
    expect(fast.read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(hub.get(slow.id)?.status).toBe('failing');
    expect(hub.get(fast.id)?.status).toBe('ok');
    expect(slow.read).toHaveBeenCalledOnce();
    expect(fast.read).toHaveBeenCalledTimes(3);
  });

  it('devuelve undefined para un sentido ausente y copias para los encendidos', async () => {
    const sense = new FakeSense();
    const hub = makeHub(entry(sense));
    expect(hub.get('mail')).toBeUndefined();
    hub.onChange((reading) => {
      if (reading.facts !== undefined) Object.assign(reading.facts, { active: false });
    });
    hub.start();
    await vi.advanceTimersByTimeAsync(0);
    const reading = hub.get(sense.id)!;
    expect(reading.facts).toEqual({ active: true });
    reading.status = 'unknown';
    Object.assign(reading.facts ?? {}, { active: false });
    const readings = hub.all();
    Object.assign(readings[0]?.facts ?? {}, { active: false });
    readings.pop();
    expect(hub.all()).toEqual([expect.objectContaining({ status: 'ok', facts: { active: true } })]);
  });

  it('aborta la lectura, para todos los sentidos y termina en cinco segundos', async () => {
    const slow = new FakeSense();
    slow.readHangs = true;
    slow.ignoresAbort = true;
    slow.stopHangs = true;
    const failedStart = new FakeSense('music');
    failedStart.startFails = true;
    failedStart.stopFails = true;
    const active = new FakeSense('discord');
    const hub = makeHub(entry(slow), entry(failedStart), entry(active));
    const listener = vi.fn();
    const warn = vi.spyOn(logger, 'warn');
    hub.onChange(listener);
    hub.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).toHaveBeenCalledTimes(2);
    let done = false;
    const disposal = hub.dispose();
    expect(hub.dispose()).toBe(disposal);
    void disposal.then(() => {
      done = true;
    });
    expect(slow.read.mock.calls[0]?.[0].aborted).toBe(true);
    slow.finishRead?.();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(done).toBe(false);
    expect(slow.stop).toHaveBeenCalledOnce();
    expect(failedStart.stop).toHaveBeenCalledOnce();
    expect(active.stop).toHaveBeenCalledOnce();
    // El error de la parada tampoco sale en el nivel normal.
    expect(warn.mock.lastCall).toStrictEqual([
      'falló la parada del sentido',
      { id: failedStart.id },
    ]);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    hub.start();
    await vi.advanceTimersByTimeAsync(SENSE_MAX_BACKOFF_MS);
    expect(slow.read).toHaveBeenCalledOnce();
    expect(failedStart.start).toHaveBeenCalledOnce();
    expect(failedStart.read).not.toHaveBeenCalled();
    expect(active.read).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
