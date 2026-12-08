import {
  EventBus,
  Logger,
  localDay,
  type EventMap,
  type ILLMModule,
  type LLMResponse,
  type MemoryEntry,
  type MemoryQuery,
} from '@proyecto-shiro/core';
import { LocalMemory } from '@proyecto-shiro/core/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createReviewRunner,
  REVIEW_BATCH,
  REVIEW_MAX_AGE_DAYS,
  REVIEW_MAX_FAILURES,
  type ReviewRunnerOptions,
} from '../../../src/notes/review-runner.js';
import type { CapStatus, UsageMeter } from '../../../src/usage/usage-meter.js';
import { deferred } from '../../helpers/pipeline-fakes.js';

const NOW = new Date('2026-12-08T15:00:00Z');
const SINCE = '2026-12-01T00:00:00.000Z';
const DAY_MS = 24 * 60 * 60 * 1000;
const IDLE_MS = 60_000;
const TIMEOUT_MS = 100;
const TURN = { turnId: 'turno', origin: 'user', userId: 'u1' } as const;
const EMPTY = { text: '{"changes":[]}' };
const OPEN = {
  text: JSON.stringify({
    changes: [{ op: 'open', kind: 'topic', text: 'Probar la voz nueva', sources: ['m1'] }],
  }),
};

const resources: { runner: ReturnType<typeof createReviewRunner>; memory: LocalMemory }[] = [];

function setup(options: Partial<Pick<ReviewRunnerOptions, 'reviewer' | 'usage'>> = {}) {
  vi.useFakeTimers();
  const logger = new Logger('error');
  const child = new Logger('error');
  const warn = vi.spyOn(child, 'warn');
  const info = vi.spyOn(child, 'info');
  vi.spyOn(logger, 'child').mockReturnValue(child);
  const bus = new EventBus<EventMap>({ logger });
  const memory = new LocalMemory({ dbPath: ':memory:' });
  const { notes } = memory;
  const query = vi.fn((filter: MemoryQuery) => Promise.resolve().then(() => memory.query(filter)));
  const generate = vi.fn<ILLMModule['generate']>().mockResolvedValue(EMPTY);
  const queueIdle = vi.fn(() => true);
  const capStatus = vi.fn<() => CapStatus>(() => 'under');
  const onChanged = vi.fn();
  let clock = NOW.getTime();
  const now = vi.fn(() => new Date(clock));
  const runner = createReviewRunner({
    bus,
    notes,
    query,
    reviewer: 'cloud',
    llm: { id: 'llm:test', generate },
    queueIdle,
    capStatus,
    idleMs: IDLE_MS,
    timeoutMs: TIMEOUT_MS,
    userId: 'u1',
    logger,
    onChanged,
    now,
    ...options,
  });
  resources.push({ runner, memory });

  function save(id: string, entry: Partial<MemoryEntry> = {}) {
    memory.save({
      id,
      timestamp: now().toISOString(),
      role: 'user',
      userId: 'u1',
      text: id,
      ...entry,
    });
  }

  async function tick() {
    runner.tick();
    await vi.advanceTimersByTimeAsync(0);
  }

  function advance(ms: number) {
    clock += ms;
  }

  function ended() {
    return bus.emit('turn:ended', { ...TURN, outcome: 'replied' });
  }

  async function nextPause() {
    await ended();
    advance(IDLE_MS);
    await tick();
  }

  return {
    runner,
    bus,
    notes,
    query,
    generate,
    queueIdle,
    capStatus,
    onChanged,
    warn,
    info,
    now,
    save,
    tick,
    advance,
    ended,
    nextPause,
  };
}

function withOwner(options?: Parameters<typeof setup>[0]) {
  const t = setup(options);
  t.notes.setReviewMarker({ since: SINCE });
  t.save('dueño');
  return t;
}

function withUsage() {
  const onLLM = vi.fn();
  const finish = vi.fn(() => Promise.resolve());
  const forTurn = vi.fn<UsageMeter['forTurn']>(() => ({ onLLM, finish, meterTTS: (tts) => tts }));
  const usage: UsageMeter = { forTurn, report: () => Promise.resolve(), capStatus: () => 'under' };
  return { ...withOwner({ usage }), onLLM, finish, forTurn };
}

afterEach(async () => {
  for (const { runner, memory } of resources.splice(0)) {
    runner.dispose();
    await runner.stop();
    memory.close();
  }
  vi.useRealTimers();
});

describe('repaso de apuntes', () => {
  it('inicializa el marcador en el momento de la primera pasada', async () => {
    const t = setup();
    t.save('conversación anterior', { timestamp: SINCE });
    await t.tick();

    expect(t.notes.reviewMarker()).toEqual({ since: NOW.toISOString() });
    expect(t.query).not.toHaveBeenCalled();
    expect(t.generate).not.toHaveBeenCalled();
  });

  it('repasa al arrancar, aplica los cambios y avisa con el marcador al final del lote', async () => {
    const t = withOwner();
    t.advance(1);
    t.save('respuesta', { role: 'assistant' });
    t.generate.mockResolvedValueOnce(OPEN);
    await t.tick();

    expect(t.generate).toHaveBeenCalledOnce();
    expect(t.generate.mock.calls[0]?.[0].userId).toBe('u1');
    expect(t.generate.mock.calls[0]?.[0].text).toContain('respuesta');
    expect(t.notes.open()).toMatchObject([{ text: 'Probar la voz nueva', sourceIds: ['dueño'] }]);
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE, afterId: 'respuesta' });
    expect(t.onChanged).toHaveBeenCalledOnce();
    expect(t.info).toHaveBeenCalledWith(expect.any(String), {
      opened: 1,
      updated: 0,
      closed: 0,
      rejected: 0,
    });
  });

  it('avanza el marcador sin avisar si no se aplicó ningún cambio', async () => {
    const t = withOwner();
    await t.tick();

    expect(t.notes.reviewMarker()).toEqual({ since: SINCE, afterId: 'dueño' });
    expect(t.onChanged).not.toHaveBeenCalled();
  });

  it('espera la pausa completa a partir del final del turno', async () => {
    const t = withOwner();
    await t.bus.emit('turn:accepted', TURN);
    t.advance(IDLE_MS);
    await t.ended();
    t.advance(IDLE_MS - 1);
    await t.tick();
    expect(t.generate).not.toHaveBeenCalled();

    t.advance(1);
    await t.tick();
    expect(t.generate).toHaveBeenCalledOnce();
  });

  it('mide también desde la aceptación de un turno', async () => {
    const t = withOwner();
    await t.bus.emit('turn:accepted', TURN);
    await t.tick();
    expect(t.query).not.toHaveBeenCalled();
  });

  it('espera a que la cola quede vacía', async () => {
    const t = withOwner();
    t.queueIdle.mockReturnValue(false);
    await t.tick();
    expect(t.query).not.toHaveBeenCalled();

    t.queueIdle.mockReturnValue(true);
    await t.tick();
    expect(t.generate).toHaveBeenCalledOnce();
  });

  it('omite una pausa con solo respuestas de Shiro después del marcador', async () => {
    const t = withOwner();
    t.notes.setReviewMarker({ since: SINCE, afterId: 'dueño' });
    t.advance(1);
    t.save('respuesta', { role: 'assistant' });
    await t.tick();

    expect(t.query).toHaveBeenCalledOnce();
    expect(t.generate).not.toHaveBeenCalled();
  });

  it('hace una sola pasada por pausa aunque queden mensajes por repasar', async () => {
    const t = withOwner();
    await t.tick();
    t.advance(IDLE_MS * 2);
    t.save('otro mensaje');
    await t.tick();
    expect(t.generate).toHaveBeenCalledOnce();

    await t.nextPause();
    expect(t.generate).toHaveBeenCalledTimes(2);
  });

  it('lee como mucho el lote más antiguo dentro del límite de edad', async () => {
    const t = setup();
    t.notes.setReviewMarker({ since: SINCE });
    t.save('mensaje caducado', {
      timestamp: new Date(NOW.getTime() - REVIEW_MAX_AGE_DAYS * DAY_MS - 1).toISOString(),
    });
    for (let i = REVIEW_BATCH; i >= 0; i--) {
      t.save(`id-${String(i)}`, { timestamp: new Date(NOW.getTime() - DAY_MS + i).toISOString() });
    }
    await t.tick();

    expect(t.query.mock.calls.map(([filter]) => filter)).toEqual([
      { roles: ['user'], keep: 'oldest', limit: 1, since: '2026-12-01T15:00:00.000Z' },
      {
        roles: ['user', 'assistant'],
        keep: 'oldest',
        limit: REVIEW_BATCH,
        since: '2026-12-01T15:00:00.000Z',
      },
    ]);
    const prompt = t.generate.mock.calls[0]?.[0].text;
    expect(prompt?.match(/^m\d+ ·/gm)).toHaveLength(REVIEW_BATCH);
    expect(prompt).not.toContain('mensaje caducado');
    expect(prompt).not.toContain(`id-${String(REVIEW_BATCH)}`);
    expect(prompt?.indexOf('id-0')).toBeLessThan(prompt?.indexOf('id-1') ?? 0);
    expect(t.notes.reviewMarker()).toEqual({
      since: SINCE,
      afterId: `id-${String(REVIEW_BATCH - 1)}`,
    });
  });

  it('omite las respuestas excluidas, pero las da por repasadas', async () => {
    const t = withOwner();
    t.advance(1);
    t.save('respuesta excluida', { role: 'assistant', metadata: { unreviewable: true } });
    await t.tick();

    const prompt = t.generate.mock.calls[0]?.[0].text;
    expect(prompt).toContain('dueño');
    expect(prompt).not.toContain('respuesta excluida');
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE, afterId: 'respuesta excluida' });
  });

  it('avanza sin llamar si todo el lote está excluido', async () => {
    const t = setup();
    t.notes.setReviewMarker({ since: SINCE });
    for (let i = 0; i < REVIEW_BATCH; i++) {
      t.save(`excluido-${String(i)}`, { role: 'assistant', metadata: { unreviewable: true } });
      t.advance(1);
    }
    t.save('mensaje posterior al lote');
    await t.tick();

    expect(t.generate).not.toHaveBeenCalled();
    expect(t.notes.reviewMarker()).toEqual({
      since: SINCE,
      afterId: `excluido-${String(REVIEW_BATCH - 1)}`,
    });
  });

  it.each(['reached', 'unknown'] as const)('con tope %s solo repasa en local', async (status) => {
    const cloud = withOwner();
    cloud.capStatus.mockReturnValue(status);
    await cloud.tick();
    expect(cloud.query).not.toHaveBeenCalled();

    const local = withOwner({ reviewer: 'local' });
    local.capStatus.mockReturnValue(status);
    await local.tick();
    expect(local.capStatus).not.toHaveBeenCalled();
    expect(local.generate).toHaveBeenCalledOnce();
  });

  it('no lanza dos pasadas a la vez', async () => {
    const t = withOwner();
    const answer = deferred<LLMResponse>();
    t.generate.mockReturnValueOnce(answer.promise);
    t.runner.tick();
    await t.tick();
    await t.tick();

    expect(t.query).toHaveBeenCalledTimes(2);
    expect(t.generate).toHaveBeenCalledOnce();
    answer.resolve(EMPTY);
    await vi.advanceTimersByTimeAsync(0);
  });

  it('un turno corta la llamada, descarta la respuesta y permite repetir tras la pausa', async () => {
    const t = withOwner();
    const answer = deferred<LLMResponse>();
    t.generate.mockReturnValueOnce(answer.promise).mockResolvedValueOnce(OPEN);
    await t.tick();

    await t.bus.emit('turn:accepted', TURN);
    expect(t.generate.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    answer.resolve(OPEN);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.notes.open()).toEqual([]);
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE });
    expect(t.warn).not.toHaveBeenCalled();
    expect(t.onChanged).not.toHaveBeenCalled();

    await t.nextPause();
    expect(t.generate).toHaveBeenCalledTimes(2);
    expect(t.notes.open()).toHaveLength(1);
  });

  it.each(['modelo', 'respuesta', 'aplicación'])(
    'reintenta si falla el %s y da por repasado el lote al tercer fallo',
    async (failure) => {
      const t = withOwner();
      if (failure === 'modelo') t.generate.mockRejectedValue(new Error('modelo caído'));
      if (failure === 'respuesta') t.generate.mockResolvedValue({ text: 'sin JSON' });
      if (failure === 'aplicación') {
        vi.spyOn(t.notes, 'apply').mockImplementation(() => {
          throw new Error('disco lleno');
        });
      }

      await t.tick();
      for (let count = 1; count < REVIEW_MAX_FAILURES; count++) {
        expect(t.notes.reviewMarker()).toEqual({ since: SINCE });
        await t.tick();
        expect(t.generate).toHaveBeenCalledTimes(count);
        await t.nextPause();
      }
      expect(t.notes.reviewMarker()).toEqual({ since: SINCE, afterId: 'dueño' });
      expect(t.warn).toHaveBeenCalledTimes(REVIEW_MAX_FAILURES + 1);
    },
  );

  it('reinicia el recuento de fallos si cambia la primera entrada del lote', async () => {
    const t = withOwner();
    t.generate.mockRejectedValue(new Error('modelo caído'));
    await t.tick();
    await t.nextPause();

    t.notes.setReviewMarker({ since: SINCE, afterId: 'dueño' });
    t.save('mensaje nuevo');
    await t.nextPause();
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE, afterId: 'dueño' });
    expect(t.warn).toHaveBeenLastCalledWith(expect.any(String), {
      firstId: 'mensaje nuevo',
      count: 1,
      error: 'Error',
    });
  });

  it('reinicia el recuento de fallos después de una pasada exitosa', async () => {
    const t = withOwner();
    t.generate.mockRejectedValueOnce(new Error('modelo caído'));
    await t.tick();
    await t.nextPause();
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE, afterId: 'dueño' });

    t.notes.setReviewMarker({ since: SINCE });
    t.generate.mockRejectedValueOnce(new Error('modelo caído'));
    await t.nextPause();
    expect(t.warn).toHaveBeenLastCalledWith(expect.any(String), {
      firstId: 'dueño',
      count: 1,
      error: 'Error',
    });
  });

  it('agota el plazo sin abortar ni aplicar la respuesta tardía, y espera a que el modelo suelte', async () => {
    const t = withUsage();
    const answer = deferred<LLMResponse>();
    t.generate.mockReturnValueOnce(answer.promise);
    await t.tick();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    expect(t.warn).toHaveBeenCalledWith(expect.any(String), { firstId: 'dueño', count: 1 });
    expect(t.generate.mock.calls[0]?.[0].signal?.aborted).toBe(false);
    expect(t.finish).not.toHaveBeenCalled();
    await t.nextPause();
    expect(t.generate).toHaveBeenCalledOnce();

    answer.resolve(OPEN);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.finish).toHaveBeenCalledOnce();
    expect(t.notes.open()).toEqual([]);
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE });
    await t.tick();
    expect(t.generate).toHaveBeenCalledTimes(2);
  });

  it('anota el gasto a nombre de Shiro y lo cierra cuando acaba la petición', async () => {
    const t = withUsage();
    const answer = deferred<LLMResponse>();
    t.generate.mockReturnValueOnce(answer.promise);
    await t.tick();
    expect(t.forTurn).toHaveBeenCalledOnce();
    expect(t.forTurn).toHaveBeenCalledWith('shiro');
    expect(t.finish).not.toHaveBeenCalled();

    const call = { provider: 'ollama', model: 'local', inputTokens: 10, outputTokens: 1 };
    t.generate.mock.calls[0]?.[0].onUsage?.(call);
    expect(t.onLLM).toHaveBeenCalledOnce();
    expect(t.onLLM).toHaveBeenCalledWith(call);
    answer.resolve(EMPTY);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.finish).toHaveBeenCalledOnce();
  });

  it('recoloca en el presente el marcador cuya entrada ya no existe', async () => {
    const t = withOwner();
    t.notes.setReviewMarker({ since: SINCE, afterId: 'borrado' });
    await t.tick();

    expect(t.warn).toHaveBeenCalledOnce();
    expect(t.generate).not.toHaveBeenCalled();
    expect(t.notes.reviewMarker()).toEqual({ since: NOW.toISOString() });
  });

  it('avisa de un fallo de lectura sin avanzar el marcador ni contar un fallo de lote', async () => {
    const t = withOwner();
    t.query.mockRejectedValueOnce(new Error('lectura fallida'));
    await t.tick();
    expect(t.warn).toHaveBeenCalledOnce();
    expect(t.generate).not.toHaveBeenCalled();
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE });

    t.generate.mockRejectedValueOnce(new Error('modelo caído'));
    await t.nextPause();
    expect(t.warn).toHaveBeenLastCalledWith(expect.any(String), {
      firstId: 'dueño',
      count: 1,
      error: 'Error',
    });
  });

  it('stop corta la petición y suelta la memoria aunque el modelo no haya resuelto', async () => {
    const t = withOwner();
    const answer = deferred<LLMResponse>();
    t.generate.mockReturnValueOnce(answer.promise);
    await t.tick();

    await t.runner.stop();
    expect(t.generate.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    answer.resolve(OPEN);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.notes.open()).toEqual([]);
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE });
  });

  it('stop espera la lectura pendiente y evita empezar otra', async () => {
    const t = withOwner();
    const entries = deferred<MemoryEntry[]>();
    t.query.mockReturnValueOnce(entries.promise);
    await t.tick();

    const released = vi.fn();
    const stopping = t.runner.stop().then(released);
    await vi.advanceTimersByTimeAsync(0);
    expect(released).not.toHaveBeenCalled();

    entries.resolve([{ id: 'dueño', role: 'user', userId: 'u1', text: '', timestamp: SINCE }]);
    await stopping;
    expect(t.query).toHaveBeenCalledOnce();
    expect(t.generate).not.toHaveBeenCalled();
  });

  it('una pasada cortada por stop se repite en la vuelta siguiente', async () => {
    const t = withOwner();
    const answer = deferred<LLMResponse>();
    t.generate.mockReturnValueOnce(answer.promise).mockResolvedValueOnce(OPEN);
    await t.tick();

    await t.runner.stop();
    answer.resolve(EMPTY);
    await vi.advanceTimersByTimeAsync(0);
    await t.tick();
    expect(t.generate).toHaveBeenCalledTimes(2);
    expect(t.notes.open()).toHaveLength(1);
  });

  it('ni un turno ni un vaciado abortan una petición que ya agotó el plazo; apagar el servidor sí', async () => {
    const t = withOwner();
    t.generate.mockReturnValueOnce(deferred<LLMResponse>().promise);
    await t.tick();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    const signal = t.generate.mock.calls[0]?.[0].signal;

    await t.bus.emit('turn:accepted', TURN);
    await t.runner.stop();
    expect(signal?.aborted).toBe(false);

    t.runner.dispose();
    expect(signal?.aborted).toBe(true);
  });

  it('avisa si al empezar caducó un apunte, aunque el modelo no proponga nada', async () => {
    const t = withOwner();
    t.notes.apply([{ op: 'open', kind: 'date', text: 'Una cita', dueOn: '2026-12-02' }], {
      today: '2026-12-01',
      now: new Date('2026-12-01T12:00:00Z'),
    });
    await t.tick();

    expect(t.generate).toHaveBeenCalledOnce();
    expect(t.notes.open()).toEqual([]);
    expect(t.onChanged).toHaveBeenCalledOnce();
  });

  it('borrar un apunte a mitad corta la pasada, que se repite en la vuelta siguiente', async () => {
    const t = withOwner();
    const answer = deferred<LLMResponse>();
    t.generate.mockReturnValueOnce(answer.promise).mockResolvedValueOnce(EMPTY);
    await t.tick();

    await t.bus.emit('notes:delete', { id: 'cualquiera', userId: 'me' });
    expect(t.generate.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    answer.resolve(OPEN);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.notes.open()).toEqual([]);

    await t.tick();
    expect(t.generate).toHaveBeenCalledTimes(2);
    expect(t.notes.reviewMarker()).toEqual({ since: SINCE, afterId: 'dueño' });
  });

  it('dispose corta y deja de escuchar el bus y de repasar', async () => {
    const t = withOwner();
    const answer = deferred<LLMResponse>();
    t.generate.mockReturnValueOnce(answer.promise);
    await t.tick();

    t.runner.dispose();
    expect(t.generate.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    answer.resolve(OPEN);
    t.now.mockClear();
    await t.bus.emit('turn:accepted', TURN);
    await t.nextPause();
    expect(t.now).not.toHaveBeenCalled();
    expect(t.generate).toHaveBeenCalledOnce();
    expect(t.notes.open()).toEqual([]);
  });

  it('registra recuentos e identificadores sin texto de la conversación ni de los apuntes', async () => {
    const t = withOwner();
    const message = 'Texto privado de la conversación';
    const note = 'Texto privado del apunte';
    t.save('otro', { text: message });
    t.notes.apply([{ op: 'open', kind: 'topic', text: note }], { today: localDay(NOW), now: NOW });
    t.generate.mockRejectedValueOnce(new Error(`${message} ${note}`)).mockResolvedValueOnce(OPEN);
    await t.tick();
    await t.nextPause();

    expect(t.generate.mock.calls[0]?.[0].text).toContain(message);
    expect(t.generate.mock.calls[0]?.[0].text).toContain(note);
    expect(t.warn).toHaveBeenCalledOnce();
    expect(t.info).toHaveBeenCalledOnce();
    const logs = JSON.stringify([t.warn.mock.calls, t.info.mock.calls]);
    expect(logs).not.toContain(message);
    expect(logs).not.toContain(note);
    expect(logs).not.toContain('Probar la voz nueva');
  });
});
