/**
 * Tests del wiring `useCompanionState` ↔ EventBus.
 *
 * Enfoque del archivo: el reducer puro tiene su propio archivo de tests
 * (`companion-reducer.test.ts`). Aquí cubrimos lo que *el hook* añade:
 * el ciclo `stt:transcribed` → emit `user:message` → reducer dispatch
 * `USER_SAID` → historial actualizado.
 *
 * Mecánica: usamos el `EventBus` real con `InProcessTransport` y
 * `renderHook` + `act` para conducir la cadena de efectos asíncronos.
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type IEventBus,
  type Note,
} from '@proyecto-shiro/core';
import { BusProvider } from '../src/bus-context';
import { useCompanionState } from '../src/state/useCompanionState';

function makeBus(): IEventBus<EventMap> {
  return new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
}

function wrap(bus: IEventBus<EventMap>) {
  return ({ children }: { children: ReactNode }) => <BusProvider bus={bus}>{children}</BusProvider>;
}

describe('useCompanionState — modo de actividad (ADR 0037 §6 y §10)', () => {
  const changed = (activity: unknown, scope: unknown): EventMap['presence:changed'] => ({
    state: 'awake',
    activity: activity as EventMap['presence:changed']['activity'],
    reason: 'activity',
    scope: scope as EventMap['presence:changed']['scope'],
    userId: 'me',
  });
  const snapshot = (text: string, scope: 'private' | 'public'): EventMap['memory:snapshot'] => ({
    entries: [
      { id: text, role: 'user', text, timestamp: '2026-12-08T10:00:00.000Z', userId: 'me' },
    ],
    scope,
    userId: 'me',
  });

  it('guarda el modo y el ámbito que anuncia el servidor', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('presence:changed', changed('streaming', 'public'));
    });

    expect(result.current[0].activity).toEqual({ mode: 'streaming', scope: 'public' });
  });

  it('de un modo que no conoce se queda con el ámbito', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('presence:changed', changed('nadando', 'public'));
    });

    expect(result.current[0].activity).toEqual({ mode: null, scope: 'public' });
  });

  it('ignora un anuncio sin un ámbito válido', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('presence:changed', changed('streaming', 'secreto'));
    });

    expect(result.current[0].activity).toBeNull();
  });

  it('al pasar a público pinta el historial público, y no uno privado que llegue después', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    const texts = () => result.current[0].history.map(({ text }) => text);

    await act(async () => {
      await bus.emit('presence:changed', changed('none', 'private'));
      await bus.emit('memory:snapshot', snapshot('Mi clave es tulipán', 'private'));
    });
    expect(texts()).toEqual(['Mi clave es tulipán']);

    await act(async () => {
      await bus.emit('presence:changed', changed('streaming', 'public'));
    });
    expect(texts()).toEqual([]);

    await act(async () => {
      await bus.emit('memory:snapshot', snapshot('Hola, chat', 'public'));
      await bus.emit('memory:snapshot', snapshot('Mi clave es tulipán', 'private'));
    });
    expect(texts()).toEqual(['Hola, chat']);
  });
});

describe('useCompanionState — notes:reported', () => {
  const note: Note = {
    id: 'n1',
    text: 'Probar la voz nueva',
    kind: 'topic',
    state: 'open',
    yearly: false,
    importance: 'normal',
    sourceIds: [],
    createdAt: '2026-12-08T10:00:00.000Z',
    updatedAt: '2026-12-08T10:00:00.000Z',
    raiseCount: 0,
  };

  it('guarda los apuntes válidos y descarta los elementos inválidos', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('notes:reported', {
        notes: [note, { ...note, id: 'n2', state: 'closed' }, { ...note, id: 'n3', text: '' }],
        userId: 'me',
      });
    });

    expect(result.current[0].notes).toEqual([note]);
  });

  it('ignora los anuncios cuyo campo de apuntes no es una lista', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('notes:reported', { notes: [note], userId: 'me' });
    });
    expect(result.current[0].notes).toEqual([note]);

    await act(async () => {
      // @ts-expect-error El servidor puede enviar un campo que no sea una lista.
      await bus.emit('notes:reported', { notes: note, userId: 'me' });
    });
    expect(result.current[0].notes).toEqual([note]);
  });
});

describe('useCompanionState — wiring stt:transcribed → user:message', () => {
  it('un stt:transcribed con texto dispara user:message con ese mismo texto', async () => {
    const bus = makeBus();
    const userMessages: EventMap['user:message'][] = [];
    bus.on('user:message', (p) => {
      userMessages.push(p);
    });

    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('stt:transcribed', {
        text: 'hola Shiro',
        userId: 'me',
        isFinal: true,
      });
    });

    // El reducer apaga listening y limpia sttLive.
    expect(result.current[0].listening).toBe(false);
    expect(result.current[0].sttLive).toBe('');

    // Se emitió `user:message` y el historial captó el turno del usuario.
    await waitFor(() => {
      expect(userMessages).toHaveLength(1);
    });
    expect(userMessages[0]).toEqual({
      text: 'hola Shiro',
      userId: 'me',
      messageId: expect.any(String) as string,
    });

    await waitFor(() => {
      expect(result.current[0].history).toHaveLength(1);
    });
    expect(result.current[0].history[0]).toMatchObject({
      role: 'user',
      text: 'hola Shiro',
    });
  });

  it('un stt:transcribed con texto vacío NO emite user:message ni añade al historial', async () => {
    const bus = makeBus();
    const userMessages: EventMap['user:message'][] = [];
    bus.on('user:message', (p) => {
      userMessages.push(p);
    });

    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('stt:transcribed', { text: '', userId: 'me', isFinal: true });
    });
    await act(async () => {
      await bus.emit('stt:transcribed', { text: '   ', userId: 'me', isFinal: true });
    });

    // Verifica explícitamente que NO se emitió: sin esto, un waitFor
    // pasaría por casualidad si el evento llegara tarde.
    await new Promise((r) => setTimeout(r, 20));
    expect(userMessages).toHaveLength(0);
    expect(result.current[0].history).toHaveLength(0);
  });

  it('trimea whitespace antes de emitir user:message', async () => {
    const bus = makeBus();
    const userMessages: EventMap['user:message'][] = [];
    bus.on('user:message', (p) => {
      userMessages.push(p);
    });

    renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('stt:transcribed', {
        text: '   hola Shiro   ',
        userId: 'me',
        isFinal: true,
      });
    });

    await waitFor(() => {
      expect(userMessages).toHaveLength(1);
    });
    expect(userMessages[0]?.text).toBe('hola Shiro');
  });

  it('un user:message manual (input de texto) sigue añadiéndose al historial sin pasar por STT', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('user:message', { text: 'tipeado', userId: 'me' });
    });

    await waitFor(() => {
      expect(result.current[0].history).toHaveLength(1);
    });
    expect(result.current[0].history[0]?.text).toBe('tipeado');
  });
});

it('guarda el nivel y el tope del servidor y descarta los anuncios inválidos', async () => {
  const bus = makeBus();
  const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
  expect(result.current[0].initiative).toBeNull();

  await act(async () => {
    await bus.emit('initiative:changed', { level: 'normal', capReached: true, userId: 'me' });
  });
  expect(result.current[0].initiative).toEqual({ level: 'normal', capReached: true });

  await act(async () => {
    await bus.emit('initiative:changed', {
      // @ts-expect-error Un anuncio del servidor puede traer un nivel desconocido.
      level: 'new',
      capReached: false,
      userId: 'me',
    });
    await bus.emit('initiative:changed', {
      level: 'off',
      // @ts-expect-error El indicador recibido puede no ser booleano.
      capReached: 'true',
      userId: 'me',
    });
  });
  expect(result.current[0].initiative).toEqual({ level: 'normal', capReached: true });
});

it('lleva al historial el origen propio y solo los disparos conocidos', async () => {
  const bus = makeBus();
  const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
  const reply = {
    origin: 'shiro',
    text: 'hola',
    emotion: 'neutral',
    latencyMs: 1,
    userId: 'me',
  } as const;
  const trigger = { sense: 'app', kind: 'return' } as const;
  await act(async () => {
    await bus.emit('llm:responded', { ...reply, turnId: 'a', trigger });
    await bus.emit('llm:responded', {
      ...reply,
      turnId: 'b',
      // @ts-expect-error El servidor puede conocer un tipo nuevo.
      trigger: { sense: 'app', kind: 'new' },
    });
  });
  expect(result.current[0].history[0]).toMatchObject({ origin: 'shiro', trigger });
  expect(result.current[0].history[1]).toHaveProperty('origin', 'shiro');
  expect(result.current[0].history[1]).not.toHaveProperty('trigger');
});

describe('useCompanionState — flujo conversacional completo voz → respuesta', () => {
  it('voz → user:message → router:routed → llm:responded → tts:audio-ended deja el estado consistente', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    // 1. Usuario aprieta Space (el hook PTT real emitiría esto al
    //    arrancar la captura; aquí lo simulamos).
    await act(async () => {
      await bus.emit('stt:listening', { userId: 'me' });
    });
    expect(result.current[0].listening).toBe(true);

    // 2. Partials llegan mientras habla — el subtítulo en vivo se llena.
    await act(async () => {
      await bus.emit('stt:partial', { text: 'hola', userId: 'me' });
    });
    expect(result.current[0].sttLive).toBe('hola');

    // 3. Final del STT — el hook debe emitir user:message
    //    automáticamente, lo que arranca el pipeline server-side.
    await act(async () => {
      await bus.emit('stt:transcribed', {
        text: 'hola Shiro',
        userId: 'me',
        isFinal: true,
      });
    });
    expect(result.current[0].listening).toBe(false);
    expect(result.current[0].sttLive).toBe('');
    await waitFor(() => {
      expect(result.current[0].history).toHaveLength(1);
    });

    await act(async () => {
      await bus.emit('turn:accepted', { origin: 'user', turnId: 't1', userId: 'me' });
    });
    expect(result.current[0].thinking).toBe(true);
    expect(result.current[0].routedTo).toBeNull();
    await act(async () => {
      await bus.emit('router:routed', { tier: 'local', userId: 'me', turnId: 't1' });
    });
    expect(result.current[0].thinking).toBe(true);
    expect(result.current[0].routedTo).toBe('local');

    // 5. LLM responde.
    await act(async () => {
      await bus.emit('llm:responded', {
        text: '¡Hola! ¿Cómo estás?',
        emotion: 'divertida',
        tier: 'local',
        userId: 'me',
        latencyMs: 320,
        turnId: 't1',
        origin: 'user',
      });
    });
    expect(result.current[0].thinking).toBe(false);
    expect(result.current[0].speaking).toBe(true);
    expect(result.current[0].emotion).toBe('divertida');

    // El historial tiene el turno del usuario + la respuesta de Shiro.
    expect(result.current[0].history).toHaveLength(2);
    expect(result.current[0].history[0]?.role).toBe('user');
    expect(result.current[0].history[1]?.role).toBe('shiro');
    expect(result.current[0].history[1]?.text).toBe('¡Hola! ¿Cómo estás?');

    // 6. TTS termina.
    await act(async () => {
      await bus.emit('tts:audio-ended', { userId: 'me' });
    });
    expect(result.current[0].speaking).toBe(false);
    expect(result.current[0].thinking).toBe(false);
  });

  it('si el LLM no responde, el historial mantiene el turno del usuario (no se pierde)', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('stt:transcribed', {
        text: 'hola Shiro',
        userId: 'me',
        isFinal: true,
      });
    });

    await waitFor(() => {
      expect(result.current[0].history).toHaveLength(1);
    });
    expect(result.current[0].history[0]?.text).toBe('hola Shiro');
    // No depende de respuestas ulteriores — el "tú dijiste" queda guardado.
  });
});

describe('useCompanionState — hot path no se rompe por suscripciones', () => {
  it('múltiples ciclos de PTT consecutivos no apilan dispatches duplicados', async () => {
    const bus = makeBus();
    const userMessages: EventMap['user:message'][] = [];
    bus.on('user:message', (p) => {
      userMessages.push(p);
    });

    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    for (let i = 0; i < 3; i += 1) {
      // Secuencial a propósito — emulamos 3 turnos de PTT uno tras otro.
      await act(async () => {
        await bus.emit('stt:transcribed', {
          text: `turno ${i}`,
          userId: 'me',
          isFinal: true,
        });
      });
    }

    await waitFor(() => {
      expect(userMessages).toHaveLength(3);
    });
    expect(userMessages.map((m) => m.text)).toEqual(['turno 0', 'turno 1', 'turno 2']);
    expect(new Set(userMessages.map((m) => m.messageId)).size).toBe(3);
    expect(result.current[0].history).toHaveLength(3);
  });

  it('un suscriptor externo a user:message recibe el mensaje que el hook emite (interop con otros componentes)', async () => {
    const bus = makeBus();
    const externalListener = vi.fn();
    bus.on('user:message', externalListener);

    renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('stt:transcribed', {
        text: 'desde STT',
        userId: 'me',
        isFinal: true,
      });
    });

    await waitFor(() => {
      expect(externalListener).toHaveBeenCalledWith({
        text: 'desde STT',
        userId: 'me',
        messageId: expect.any(String) as string,
      });
    });
  });
});

describe('useCompanionState — turnos aceptados', () => {
  const user = { userId: 'me', origin: 'user' } as const;

  it('enlaza cada mensaje con su turno aunque el texto sea idéntico', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    await act(async () => {
      for (const messageId of ['m1', 'm2']) {
        await bus.emit('user:message', { text: 'hola', userId: 'me', messageId });
      }
      await bus.emit('turn:accepted', { ...user, turnId: 'b', messageId: 'm2' });
      await bus.emit('turn:accepted', { ...user, turnId: 'a', messageId: 'm1' });
    });
    expect(result.current[0].history.map((m) => m.turnId)).toEqual(['a', 'b']);
  });

  it.each(['shiro', 'system'] as const)(
    'el turno de origen %s queda discreto hasta el texto',
    async (origin) => {
      const bus = makeBus();
      const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
      await act(async () => {
        await bus.emit('turn:accepted', { origin, turnId: 'a', userId: 'me' });
        await bus.emit('router:routed', { tier: 'local', turnId: 'a', userId: 'me' });
      });
      expect(result.current[0].thinking).toBe(false);
      expect(result.current[0].speaking).toBe(false);
    },
  );

  it.each(['cancelled', 'silent', 'failed'] as const)(
    'un fin %s sin texto retira solo su turno',
    async (outcome) => {
      const bus = makeBus();
      const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
      await act(async () => {
        await bus.emit('turn:accepted', { ...user, turnId: 'a' });
        await bus.emit('turn:accepted', { ...user, turnId: 'b' });
        await bus.emit('turn:ended', { ...user, turnId: 'a', outcome });
      });
      expect(result.current[0].thinking).toBe(true);
      await act(async () => {
        await bus.emit('turn:ended', { ...user, turnId: 'b', outcome });
      });
      expect(result.current[0].thinking).toBe(false);
    },
  );

  it('mantiene la respuesta al acabar su turno y vuelve a pensar al terminar la voz', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    await act(async () => {
      await bus.emit('turn:accepted', { ...user, turnId: 'a' });
      await bus.emit('turn:accepted', { ...user, turnId: 'b' });
      await bus.emit('llm:responded', {
        ...user,
        turnId: 'a',
        text: 'hola',
        emotion: 'neutral',
        latencyMs: 1,
      });
      await bus.emit('turn:ended', { ...user, turnId: 'a', outcome: 'replied' });
    });
    expect(result.current[0]).toMatchObject({ speaking: true, thinking: false, subtitle: 'hola' });
    await act(async () => {
      await bus.emit('tts:audio-ended', { userId: 'me' });
    });
    expect(result.current[0]).toMatchObject({ speaking: false, thinking: true });
  });
});

describe('useCompanionState — lo que cuelga de un mensaje (RD-4)', () => {
  const user = { userId: 'me', turnId: 't1' };
  async function asked() {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    await act(async () => {
      await bus.emit('user:message', { text: 'hola', userId: 'me', messageId: 'm1' });
      await bus.emit('turn:accepted', { ...user, origin: 'user', messageId: 'm1' });
    });
    return { bus, message: () => result.current[0].history[0], state: () => result.current[0] };
  }

  it.each([
    ['un fallo con su motivo', { reason: 'quota', tier: 'cloud' }, 'quota', 'cloud'],
    ['un motivo que no conoce', { reason: 'inventado', tier: 'cloud' }, 'unknown', 'cloud'],
    ['un nivel que no conoce, como local', { reason: 'empty', tier: 'otro' }, 'empty', 'local'],
  ])('apunta %s', async (_what, payload, reason, tier) => {
    const { bus, message } = await asked();
    await act(() => bus.emit('llm:failed', { ...user, ...payload } as EventMap['llm:failed']));
    expect(message()?.failures).toEqual([{ reason, tier }]);
  });

  it('un turno que acaba fallido se apunta aunque nadie dijera por qué', async () => {
    const { bus, message } = await asked();
    await act(() => bus.emit('turn:ended', { ...user, origin: 'user', outcome: 'failed' }));
    expect(message()?.failures).toEqual([{ reason: 'unknown', tier: 'local' }]);
  });

  it('apunta una acción, y no una con una forma que no entiende', async () => {
    const { bus, message } = await asked();
    const report = { toolId: 'fs:read', subject: 'a.txt', ok: true, approved: null };
    await act(async () => {
      await bus.emit('tool:reported', { ...user, ...report });
      await bus.emit('tool:reported', {
        ...user,
        toolId: 7,
      } as unknown as EventMap['tool:reported']);
    });
    expect(message()?.actions).toEqual([{ ...report, timestamp: expect.any(String) as string }]);
  });

  it('pedir que repita la pone a hablar con ese texto', async () => {
    const { bus, state } = await asked();
    await act(() => bus.emit('tts:repeat', { turnId: 'r1', text: 'Tres cosas.', userId: 'me' }));
    expect(state()).toMatchObject({ speaking: true, subtitle: 'Tres cosas.' });
    // El de otro turno sin voz no la calla; el suyo, sí.
    await act(() => bus.emit('tts:audio-ended', { userId: 'me', turnId: 'otro' }));
    expect(state().speaking).toBe(true);
    await act(() => bus.emit('tts:audio-ended', { userId: 'me', turnId: 'r1' }));
    expect(state().speaking).toBe(false);
  });

  it('del historial toma los turnos en marcha, si los entiende', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    const snapshot = { entries: [], userId: 'me' };
    await act(async () => {
      await bus.emit('memory:snapshot', { ...snapshot, pendingTurnIds: ['t1'] });
      await bus.emit('memory:snapshot', {
        ...snapshot,
        pendingTurnIds: 'todos',
      } as unknown as EventMap['memory:snapshot']);
    });
    expect(result.current[0]).toMatchObject({ thinking: true, pendingTurnIds: ['t1'] });
  });
});

describe('useCompanionState — respuestas sin modelo (ADR 0036)', () => {
  it('un aviso del sistema, que no trae nivel, entra en el chat sin etiqueta de modelo', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('llm:responded', {
        text: 'He terminado la propuesta.',
        emotion: 'neutral',
        userId: 'me',
        latencyMs: 0,
        turnId: 's1',
        origin: 'system',
      });
    });

    const [state] = result.current;
    expect(state.history).toHaveLength(1);
    expect(state.history[0]).toMatchObject({ role: 'shiro', turnId: 's1' });
    expect(state.history[0]).not.toHaveProperty('tier');
  });
});

describe('useCompanionState — tiempos del turno (P-16)', () => {
  it('los tiempos de turn:measured acaban en la respuesta de ese mismo turno', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('llm:responded', {
        text: 'respuesta A',
        emotion: 'neutral',
        userId: 'me',
        tier: 'local',
        latencyMs: 900,
        turnId: 'a',
        origin: 'user',
      });
      await bus.emit('llm:responded', {
        text: 'respuesta B',
        emotion: 'neutral',
        userId: 'me',
        tier: 'local',
        latencyMs: 300,
        turnId: 'b',
        origin: 'user',
      });
      await bus.emit('turn:measured', {
        userId: 'me',
        turnId: 'a',
        origin: 'user',
        tier: 'local',
        stages: { llm: 900, tts: 500 },
        totalMs: 1_400,
      });
    });

    const [state] = result.current;
    expect(state.history.map((message) => message.voiceReadyMs)).toEqual([1_400, undefined]);
  });
});

describe('useCompanionState — memory:cleared', () => {
  it('cuando el servidor borra memoria, el chat pierde lo borrado', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    await act(async () => {
      await bus.emit('memory:snapshot', {
        userId: 'default',
        entries: [
          {
            id: 'a',
            role: 'user',
            text: 'ayer',
            timestamp: '2026-11-27T20:00:00.000Z',
            userId: 'me',
          },
          {
            id: 'b',
            role: 'user',
            text: 'hoy',
            timestamp: '2026-11-28T18:00:00.000Z',
            userId: 'me',
          },
        ],
      });
    });
    expect(result.current[0].history).toHaveLength(2);

    await act(async () => {
      await bus.emit('memory:cleared', {
        scope: 'today',
        deleted: 1,
        since: '2026-11-28T05:00:00.000Z',
        lettaPending: false,
        userId: 'default',
      });
    });

    expect(result.current[0].history.map((m) => m.text)).toEqual(['ayer']);
  });

  it('si se pidió borrar y la respuesta se perdió, la instantánea de la reconexión manda en el chat', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    const entry = (id: string, text: string, timestamp: string) => ({
      id,
      role: 'user' as const,
      text,
      timestamp,
      userId: 'me',
    });
    const yesterday = entry('a', 'ayer', '2026-11-27T20:00:00.000Z');
    await act(async () => {
      await bus.emit('memory:snapshot', {
        userId: 'default',
        entries: [yesterday, entry('b', 'hoy', '2026-11-28T18:00:00.000Z')],
      });
    });

    // La sección Memoria confirma el borrado; `memory:cleared` no llega nunca.
    await act(async () => {
      await bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });
    });
    // Al reconectar, el servidor manda lo que queda en la memoria.
    await act(async () => {
      await bus.emit('memory:snapshot', { userId: 'default', entries: [yesterday] });
    });

    expect(result.current[0].history.map((m) => m.text)).toEqual(['ayer']);
  });

  it('si el servidor rechaza el borrado sin tocar nada, una instantánea posterior no cambia el chat', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    await act(async () => {
      await bus.emit('memory:snapshot', {
        userId: 'default',
        entries: [
          {
            id: 'a',
            role: 'user',
            text: 'ayer',
            timestamp: '2026-11-27T20:00:00.000Z',
            userId: 'me',
          },
        ],
      });
      await bus.emit('memory:clear', { token: 'ficha-1', userId: 'me' });
      await bus.emit('memory:clear-rejected', { reason: 'expired', userId: 'default' });
      await bus.emit('memory:snapshot', { userId: 'default', entries: [] });
    });

    expect(result.current[0].history.map((m) => m.text)).toEqual(['ayer']);
  });
});

describe('useCompanionState — sense:changed (ADR 0038 §10)', () => {
  const facts = { active: true, idle_minutes: 0, program: 'Visual Studio Code', kind: 'work' };

  it('guarda el estado y los datos de un sentido, y los borra con un anuncio sin datos', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      await bus.emit('sense:changed', { id: 'computer', status: 'ok', facts, userId: 'default' });
    });
    expect(result.current[0].senses).toEqual([{ id: 'computer', status: 'ok', facts }]);

    // Lo que llega al poner un modo público: el mismo sentido, ya sin datos.
    await act(async () => {
      await bus.emit('sense:changed', { id: 'computer', status: 'ok', userId: 'default' });
    });
    expect(result.current[0].senses).toEqual([{ id: 'computer', status: 'ok' }]);
  });

  it('ignora un anuncio que no entiende', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });

    await act(async () => {
      // @ts-expect-error Un servidor más nuevo puede mandar un estado que este cliente no conoce.
      await bus.emit('sense:changed', { id: 'computer', status: 'asleep', userId: 'default' });
    });
    expect(result.current[0].senses).toEqual([]);
  });
});

describe('useCompanionState — live:changed (ADR 0039 §12)', () => {
  it('guarda cómo va el directo e ignora un anuncio que no entiende', async () => {
    const bus = makeBus();
    const { result } = renderHook(() => useCompanionState(), { wrapper: wrap(bus) });
    const channel = { id: 'twitch', state: 'connected' as const, messagesPerMinute: 5 };

    await act(async () => {
      await bus.emit('live:changed', { enabled: true, channel, userId: 'default' });
    });
    expect(result.current[0].live).toEqual({ enabled: true, channel });

    await act(async () => {
      await bus.emit('live:changed', {
        enabled: true,
        // @ts-expect-error Un servidor más nuevo puede mandar un estado que este cliente no conoce.
        channel: { ...channel, state: 'asleep' },
        userId: 'default',
      });
    });
    expect(result.current[0].live).toEqual({ enabled: true, channel });
  });
});
