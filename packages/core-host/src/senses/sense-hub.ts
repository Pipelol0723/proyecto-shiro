/**
 * Lo último que se sabe de cada sentido (ADR 0038 §5 a §7).
 *
 * El servidor pregunta a cada sentido encendido cada cierto tiempo y guarda
 * solo su última lectura, en memoria. Las reglas, la presencia y el contexto
 * de los turnos se lo preguntan a este objeto: no leen el bus, así que un
 * evento de un cliente no puede cambiar un dato.
 *
 * Los límites los pone el servidor y no el sentido: nunca dos lecturas del
 * mismo sentido a la vez, diez segundos por lectura y, tras un fallo, una
 * espera que se duplica hasta quince minutos. Una lectura fallida borra la
 * anterior: con `failing` o `unknown` todo sigue como si el sentido no
 * existiera.
 */
import {
  checkSenseFacts,
  sameSenseFacts,
  senseSpecProblems,
  SENSE_MIN_INTERVAL_SECONDS,
  type ISense,
  type Logger,
  type SenseFacts,
  type SenseFactsSpec,
  type SenseScope,
  type SenseSource,
  type SenseStatus,
} from '@proyecto-shiro/core';

/** Un sentido encendido, con sus ajustes ya validados. */
export interface SenseEntry {
  sense: ISense;
  /** Cada cuántos milisegundos se le pregunta. */
  everyMs: number;
  /** Si sus datos pueden llegar a un modelo (ajuste `in_context`). */
  inContext: boolean;
}

/** Lo que se sabe ahora de un sentido. */
export interface SenseReading {
  id: string;
  source: SenseSource;
  scope: SenseScope;
  inContext: boolean;
  status: SenseStatus;
  /** Solo con `ok`. */
  facts?: SenseFacts;
}

export interface SenseHub {
  /** Lo último que se sabe de un sentido; `undefined` si no está encendido. */
  get(id: string): SenseReading | undefined;
  /** Todos los sentidos encendidos, en el orden en que se dieron. */
  all(): SenseReading[];
  /** Avisa de cada cambio de estado o de datos. Devuelve cómo darse de baja. */
  onChange(listener: (reading: SenseReading) => void): () => void;
  /** Empieza a preguntar. Llamarlo dos veces no hace nada la segunda. */
  start(): void;
  /** Deja de preguntar y para todos los sentidos. No se queda colgado si uno no contesta. */
  dispose(): Promise<void>;
}

export const SENSE_READ_TIMEOUT_MS = 10_000;
export const SENSE_MAX_BACKOFF_MS = 15 * 60_000;

const STOP_TIMEOUT_MS = 5_000;
/** Lo que se espera, al parar, a que acabe una pregunta en curso antes de llamar a `stop`. */
const STOP_GRACE_MS = 1_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Cómo acabó una pregunta a un sentido: con datos, o con el motivo en palabras del servidor. */
interface Attempt {
  facts?: SenseFacts;
  reason?: string;
  error?: unknown;
}

interface SenseState {
  sense: ISense;
  everyMs: number;
  spec: SenseFactsSpec;
  reading: SenseReading;
  started: boolean;
  failures: number;
  timer?: ReturnType<typeof setTimeout>;
  controller?: AbortController;
  /** La pregunta en curso. Nunca rechaza. */
  operation?: Promise<Attempt>;
}

function copyReading(reading: SenseReading): SenseReading {
  return reading.facts === undefined ? { ...reading } : { ...reading, facts: { ...reading.facts } };
}

export function createSenseHub({
  senses,
  logger,
}: {
  senses: readonly SenseEntry[];
  logger: Logger;
}): SenseHub {
  const states = new Map<string, SenseState>();
  const listeners = new Set<(reading: SenseReading) => void>();
  let started = false;
  let disposal: Promise<void> | undefined;

  for (const { sense, everyMs, inContext } of senses) {
    const { id, source, scope, facts } = sense;
    const problems = senseSpecProblems(facts);
    if (problems.length > 0) throw new Error(`sentido ${id}: ${problems.join(', ')}`);
    if (states.has(id)) throw new Error(`sentido ${id}: el identificador está repetido`);
    const minimumMs = SENSE_MIN_INTERVAL_SECONDS[source] * 1000;
    if (!Number.isFinite(everyMs) || everyMs < minimumMs) {
      throw new Error(`sentido ${id}: la cadencia debe ser finita y de al menos ${minimumMs} ms`);
    }

    const spec: SenseFactsSpec = Object.freeze(
      Object.fromEntries(
        Object.entries(facts).map(([name, fact]) => [
          name,
          Object.freeze(
            fact.type === 'enum'
              ? { type: fact.type, values: Object.freeze([...fact.values]) }
              : { type: fact.type },
          ),
        ]),
      ),
    );
    states.set(id, {
      sense,
      everyMs,
      spec,
      reading: { id, source, scope, inContext, status: 'unknown' },
      started: false,
      failures: 0,
    });
  }

  function publish(state: SenseState, { facts, reason, error }: Attempt): void {
    const { id, source, scope, inContext, status: previousStatus } = state.reading;
    const status = facts === undefined ? 'failing' : 'ok';
    if (status === previousStatus && sameSenseFacts(state.reading.facts, facts)) return;

    const reading: SenseReading = { id, source, scope, inContext, status };
    if (facts !== undefined) reading.facts = facts;
    state.reading = reading;

    if (status !== previousStatus) {
      if (status === 'ok') logger.info('el sentido contesta', { id });
      else logger.warn('el sentido no contesta', { id, reason });
    }
    // Lo que lee un sentido, y el error que lance, solo se anotan en depuración (§6).
    if (facts !== undefined) logger.debug('cambió la lectura del sentido', { id, facts });
    else logger.debug('fallo del sentido', { id, reason, error });
    for (const listener of [...listeners]) {
      if (disposal !== undefined) break;
      if (!listeners.has(listener)) continue;
      try {
        listener(copyReading(reading));
      } catch (error) {
        // El oyente recibió la lectura: su error también puede llevarla.
        logger.warn('falló un oyente del sentido', { id });
        logger.debug('error de un oyente del sentido', { id, error });
      }
    }
  }

  function schedule(state: SenseState, delay: number, retry: () => void): void {
    // Los temporizadores de Node convierten en 1 ms una espera que excede su límite.
    const chunk = Math.min(delay, MAX_TIMER_MS);
    state.timer = setTimeout(() => {
      delete state.timer;
      if (delay > chunk) schedule(state, delay - chunk, retry);
      else retry();
    }, chunk);
  }

  async function attempt(state: SenseState, signal: AbortSignal): Promise<Attempt> {
    let reason = 'no arrancó';
    try {
      if (!state.started) {
        await state.sense.start(signal);
        // Si resolvió, está arrancado aunque llegara tarde: no se le arranca otra vez.
        state.started = true;
        signal.throwIfAborted();
      }
      reason = 'falló al leer';
      const value = await state.sense.read(signal);
      signal.throwIfAborted();
      const facts = checkSenseFacts(state.spec, value);
      return facts === undefined
        ? { reason: 'leyó algo que no encaja con lo que declara' }
        : { facts };
    } catch (error) {
      return { reason, error };
    }
  }

  async function cycle(state: SenseState): Promise<void> {
    if (disposal !== undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    state.controller = controller;
    const timeout = setTimeout(() => {
      controller.abort(new Error('se agotó el tiempo de lectura del sentido'));
    }, SENSE_READ_TIMEOUT_MS);
    state.timer = timeout;

    let onAbort: (() => void) | undefined;
    const aborted = new Promise<Attempt>((resolve) => {
      onAbort = () => resolve({ reason: 'no contestó a tiempo' });
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const operation = attempt(state, signal);
    state.operation = operation;
    void operation.then(() => {
      if (state.operation === operation) delete state.operation;
    });
    const result = await Promise.race([operation, aborted]);
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
    clearTimeout(timeout);
    delete state.timer;
    delete state.controller;

    if (disposal !== undefined) return;
    state.failures = result.facts === undefined ? state.failures + 1 : 0;
    // La espera tras un fallo se duplica hasta el tope, pero nunca baja de la
    // cadencia: los ajustes pueden espaciar las lecturas y un fallo no las acerca.
    const delay =
      state.failures === 0
        ? state.everyMs
        : Math.max(
            state.everyMs,
            Math.min(state.everyMs * 2 ** state.failures, SENSE_MAX_BACKOFF_MS),
          );
    // Tras agotarse el tiempo, la lectura anterior tiene que acabar antes de la siguiente.
    schedule(state, delay, () => {
      if (state.operation !== undefined) {
        logger.debug('la pregunta anterior al sentido sigue sin acabar', { id: state.reading.id });
      }
      void operation.then(() => {
        run(state);
      });
    });
    publish(state, result);
  }

  /** Una vuelta entera de un sentido. Si algo se escapa, queda anotado y no tumba el servidor. */
  function run(state: SenseState): void {
    cycle(state).catch((error: unknown) => {
      logger.error('se paró la consulta de un sentido', { id: state.reading.id, error });
    });
  }

  /** Espera a que acabe la pregunta en curso, ya abortada, pero solo un momento. */
  async function settle(operation: Promise<Attempt> | undefined): Promise<void> {
    if (operation === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, STOP_GRACE_MS);
    });
    await Promise.race([operation, grace]);
    clearTimeout(timer);
  }

  async function stopAll(): Promise<void> {
    const stops = Array.from(states, async ([id, state]) => {
      // Parar un sentido que aún está arrancando dejaría vivo lo que abra después.
      await settle(state.operation);
      try {
        await state.sense.stop();
      } catch (error) {
        logger.warn('falló la parada del sentido', { id });
        logger.debug('error al parar el sentido', { id, error });
      }
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timeout = setTimeout(resolve, STOP_TIMEOUT_MS);
    });
    try {
      await Promise.race([Promise.all(stops), deadline]);
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    get(id) {
      const state = states.get(id);
      return state === undefined ? undefined : copyReading(state.reading);
    },
    all() {
      return Array.from(states.values(), ({ reading }) => copyReading(reading));
    },
    onChange(listener) {
      if (disposal === undefined) listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (started || disposal !== undefined) return;
      started = true;
      for (const state of states.values()) run(state);
    },
    dispose() {
      if (disposal !== undefined) return disposal;
      disposal = stopAll();
      listeners.clear();
      for (const state of states.values()) {
        clearTimeout(state.timer);
        state.controller?.abort();
      }
      return disposal;
    },
  };
}
