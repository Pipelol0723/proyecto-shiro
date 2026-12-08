import {
  localDay,
  type EventMap,
  type IEventBus,
  type ILLMModule,
  type Logger,
  type MemoryEntry,
  type MemoryQuery,
} from '@proyecto-shiro/core';
import {
  MemoryCursorNotFoundError,
  type NoteStore,
  type ReviewMarker,
} from '@proyecto-shiro/core/node';
import type { CapStatus, UsageMeter } from '../usage/usage-meter.js';
import {
  buildReviewPrompt,
  isUnreviewable,
  parseReviewAnswer,
  type ReviewPrompt,
} from './review-prompt.js';

export const REVIEW_BATCH = 40;
export const REVIEW_MAX_AGE_DAYS = 7;
export const REVIEW_MAX_FAILURES = 3;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Qué clase de error fue, sin su mensaje: el mensaje puede citar texto de la conversación. */
function errorKind(err: unknown): { error: string; status?: number } {
  if (!(err instanceof Error)) return { error: typeof err };
  const status: unknown = (err as { status?: unknown }).status;
  return {
    error: err.name === 'Error' ? err.constructor.name : err.name,
    ...(typeof status === 'number' ? { status } : {}),
  };
}

export interface ReviewRunnerOptions {
  bus: IEventBus<EventMap>;
  notes: NoteStore;
  /** La lectura con filtros de la memoria local. */
  query: (filter: MemoryQuery) => Promise<MemoryEntry[]>;
  /** Con `none` el repaso no se crea. */
  reviewer: 'cloud' | 'local';
  llm: ILLMModule;
  queueIdle: () => boolean;
  capStatus: () => CapStatus;
  usage?: UsageMeter;
  /** Cuánto tiene que durar la pausa, en ms. */
  idleMs: number;
  /** Cuánto se espera al modelo, en ms. */
  timeoutMs: number;
  userId: string;
  logger: Logger;
  /** Se llama cuando un repaso cambió la lista de apuntes abiertos. */
  onChanged?: () => void;
  /** Para los tests. Sin ella, `() => new Date()`. */
  now?: () => Date;
}

export interface ReviewRunner {
  /** Empieza un repaso si toca. El repaso corre aparte. */
  tick(): void;
  /** Corta el repaso en marcha y espera a que suelte la memoria. */
  stop(): Promise<void>;
  dispose(): void;
}

export function createReviewRunner(options: ReviewRunnerOptions): ReviewRunner {
  const { bus, notes, query, llm, userId, timeoutMs, now = () => new Date() } = options;
  const logger = options.logger.child({ module: 'NotesReview' });
  let lastTurnAt: Date | undefined;
  let pending = true;
  let disposed = false;
  let pass: { controller: AbortController; done: Promise<void> } | undefined;
  let inFlight: AbortController | undefined;
  let failure: { firstId: string; count: number } | undefined;

  function recordFailure(
    firstId: string,
    nextMarker: ReviewMarker,
    reason: string,
    err?: unknown,
  ): void {
    const count = failure?.firstId === firstId ? failure.count + 1 : 1;
    failure = { firstId, count };
    logger.warn(reason, { firstId, count, ...(err !== undefined ? errorKind(err) : {}) });
    if (count >= REVIEW_MAX_FAILURES) {
      notes.setReviewMarker(nextMarker);
      failure = undefined;
      logger.warn('se da por repasado el lote tras varios fallos', { firstId, count });
    }
  }

  function changed(): void {
    try {
      options.onChanged?.();
    } catch (err) {
      logger.warn('no se pudo avisar del cambio en los apuntes', errorKind(err));
    }
  }

  async function ask(prompt: ReviewPrompt, controller: AbortController) {
    const { signal } = controller;
    const usage = options.usage?.forTurn('shiro');
    let stopWaiting = (): void => undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<'stopped' | 'timeout'>((resolve) => {
      stopWaiting = () => resolve('stopped');
      deadline = setTimeout(() => resolve('timeout'), timeoutMs);
      deadline.unref();
    });
    signal.addEventListener('abort', stopWaiting, { once: true });

    inFlight = controller;
    const request = (async () =>
      llm.generate({
        text: prompt.text,
        systemPrompt: prompt.systemPrompt,
        userId,
        signal,
        ...(usage !== undefined ? { onUsage: (call) => usage.onLLM(call) } : {}),
      }))();

    // El plazo suelta la pasada sin abortar la petición. El gasto se cierra
    // cuando acaba la petición real, aunque el resultado ya no se use.
    const finish = async (): Promise<void> => {
      inFlight = undefined;
      try {
        await usage?.finish();
      } catch {
        logger.warn('no se pudo cerrar el gasto del repaso');
      }
    };
    void request.then(finish, finish);

    try {
      return await Promise.race([request, stopped]);
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener('abort', stopWaiting);
    }
  }

  async function run(at: Date, controller: AbortController): Promise<void> {
    const { signal } = controller;
    if (signal.aborted) return;

    const marker = notes.reviewMarker();
    if (marker === undefined) {
      notes.setReviewMarker({ since: at.toISOString() });
      failure = undefined;
      return;
    }

    const since = new Date(
      Math.max(Date.parse(marker.since), at.getTime() - REVIEW_MAX_AGE_DAYS * DAY_MS),
    ).toISOString();
    const filter = {
      since,
      ...(marker.afterId !== undefined ? { afterId: marker.afterId } : {}),
      keep: 'oldest',
    } as const;
    let batch: MemoryEntry[];
    try {
      const owner = await query({ ...filter, roles: ['user'], limit: 1 });
      if (signal.aborted || owner.length === 0) return;
      batch = await query({ ...filter, roles: ['user', 'assistant'], limit: REVIEW_BATCH });
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof MemoryCursorNotFoundError) {
        logger.warn('ya no existe la entrada del marcador del repaso', { afterId: marker.afterId });
        notes.setReviewMarker({ since: at.toISOString() });
        failure = undefined;
      } else {
        logger.warn('no se pudo leer la memoria para el repaso', errorKind(err));
      }
      return;
    }

    const first = batch[0];
    const last = batch.at(-1);
    if (signal.aborted || first === undefined || last === undefined) return;
    const nextMarker = { since: marker.since, afterId: last.id };
    const entries = batch.filter((entry) => !isUnreviewable(entry));
    if (entries.length === 0) {
      notes.setReviewMarker(nextMarker);
      failure = undefined;
      return;
    }

    const today = localDay(at);
    const expired = notes.sweep({ today });
    if (expired.closed.length + expired.dropped.length > 0) changed();
    const prompt = buildReviewPrompt({ entries, notes: notes.open(), now: at });
    let answer;
    try {
      answer = await ask(prompt, controller);
    } catch (err) {
      if (!signal.aborted) recordFailure(first.id, nextMarker, 'falló el modelo del repaso', err);
      return;
    }
    if (signal.aborted || answer === 'stopped') return;
    if (answer === 'timeout') {
      recordFailure(first.id, nextMarker, 'el modelo no contestó al repaso a tiempo');
      return;
    }

    const changes = parseReviewAnswer(answer.text, prompt);
    if (changes === undefined) {
      recordFailure(first.id, nextMarker, 'no se pudo leer la respuesta del repaso');
      return;
    }

    let result;
    try {
      result = notes.apply(changes, { today, now: at, marker: nextMarker });
    } catch (err) {
      recordFailure(first.id, nextMarker, 'no se pudieron aplicar los cambios del repaso', err);
      return;
    }
    failure = undefined;
    const counts = {
      opened: result.opened.length,
      updated: result.updated.length,
      closed: result.closed.length,
      rejected: result.rejected.length,
    };
    logger.info('cambios del repaso aplicados', counts);
    if (counts.opened + counts.updated + counts.closed > 0) changed();
  }

  /**
   * Corta la pasada en marcha. Una petición que agotó su plazo ya no es de
   * ninguna pasada: se deja acabar, para que su gasto se anote.
   */
  function cut(): void {
    pass?.controller.abort();
  }

  const offAccepted = bus.on('turn:accepted', () => {
    lastTurnAt = now();
    cut();
  });
  // Si el dueño borra un apunte a mitad de una pasada, el modelo trabaja con
  // una lista que ya no vale: se corta y se repite en la vuelta siguiente.
  const offDeleted = bus.on('notes:delete', cut);
  const offEnded = bus.on('turn:ended', () => {
    lastTurnAt = now();
    pending = true;
  });

  return {
    tick() {
      try {
        if (disposed || pass !== undefined || inFlight !== undefined || !pending) return;
        if (!options.queueIdle()) return;
        const at = now();
        if (lastTurnAt !== undefined && at.getTime() - lastTurnAt.getTime() < options.idleMs)
          return;
        if (options.reviewer === 'cloud' && options.capStatus() !== 'under') return;

        const controller = new AbortController();
        const done = Promise.resolve()
          .then(() => run(at, controller))
          .catch((err: unknown) => {
            logger.warn('no se pudo completar el repaso', errorKind(err));
          })
          .finally(() => {
            if (!controller.signal.aborted) pending = false;
            pass = undefined;
          });
        pass = { controller, done };
      } catch {
        logger.warn('no se pudo iniciar el repaso');
      }
    },
    async stop() {
      cut();
      await pass?.done;
    },
    dispose() {
      disposed = true;
      offAccepted();
      offDeleted();
      offEnded();
      cut();
      inFlight?.abort();
    },
  };
}
