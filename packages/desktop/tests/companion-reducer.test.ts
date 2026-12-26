/**
 * Tests del reducer del companion — pure function, sin React/jsdom.
 * Validan cada acción del union de actions.
 */

import { describe, it, expect } from 'vitest';
import type { MemoryEntry, Note } from '@proyecto-shiro/core';
import {
  companionReducer,
  INITIAL_STATE,
  type CompanionAction,
  type CompanionState,
} from '../src/state/companion-reducer';
import { readOpenNotes } from '../src/state/open-notes';
import { MAX_SENSES, type SenseReport } from '../src/state/sense-report';

const baseState: CompanionState = INITIAL_STATE;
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

it('lee solo apuntes abiertos válidos y conserva el objeto original', () => {
  expect(readOpenNotes(null)).toBeUndefined();
  const result = readOpenNotes([
    note,
    null,
    { ...note, id: '' },
    { ...note, text: '' },
    { ...note, kind: 'other' },
    { ...note, state: 'dropped' },
    { ...note, yearly: 0 },
    { ...note, dueOn: null },
  ]);
  expect(result).toHaveLength(1);
  expect(result?.[0]).toBe(note);
});

describe('companionReducer', () => {
  describe('LISTEN_START', () => {
    it('activa listening y limpia sttLive y subtitle', () => {
      const result = companionReducer(
        { ...baseState, listening: false, sttLive: 'previo', subtitle: 'previo' },
        { type: 'LISTEN_START' },
      );
      expect(result.listening).toBe(true);
      expect(result.sttLive).toBe('');
      expect(result.subtitle).toBe('');
    });
  });

  describe('STT_PARTIAL', () => {
    it('actualiza sttLive sin tocar listening', () => {
      const result = companionReducer(
        { ...baseState, listening: true },
        { type: 'STT_PARTIAL', text: 'hola mu' },
      );
      expect(result.sttLive).toBe('hola mu');
      expect(result.listening).toBe(true);
    });
  });

  describe('STT_FINAL', () => {
    it('apaga listening y limpia sttLive (sin tocar el historial)', () => {
      const result = companionReducer(
        { ...baseState, listening: true, sttLive: 'hola' },
        { type: 'STT_FINAL', text: 'hola mundo', userId: 'u1' },
      );
      expect(result.listening).toBe(false);
      expect(result.sttLive).toBe('');
      // El historial lo alimenta USER_SAID (que llega por user:message),
      // no STT_FINAL, para unificar el camino tipeado/hablado.
      expect(result.history).toHaveLength(0);
      expect(result.unheard).toBe(false);
    });

    it('vacío, apunta que no se oyó nada hasta que pase algo nuevo', () => {
      const unheard = companionReducer(
        { ...baseState, listening: true },
        { type: 'STT_FINAL', text: '  ', userId: 'u1' },
      );
      expect(unheard).toMatchObject({ listening: false, unheard: true });
      for (const next of [
        { type: 'LISTEN_START' },
        { type: 'USER_SAID', text: 'hola', userId: 'u1' },
        { type: 'SHIRO_REPLY', text: 'hola', emotion: 'neutral', latencyMs: 1 },
        { type: 'CONNECTION_LOST' },
      ] as const) {
        expect(companionReducer(unheard, next).unheard).toBe(false);
      }
    });
  });

  describe('USER_SAID', () => {
    it('añade el mensaje del usuario al historial con role user', () => {
      const result = companionReducer(baseState, {
        type: 'USER_SAID',
        text: 'hola Shiro',
        userId: 'u1',
      });
      expect(result.history).toHaveLength(1);
      expect(result.history[0]?.role).toBe('user');
      expect(result.history[0]?.text).toBe('hola Shiro');
      expect(result.history[0]?.timestamp).toBeDefined();
    });

    it('preserva el resto del state', () => {
      const result = companionReducer(
        {
          ...baseState,
          listening: false,
          thinking: true,
          emotion: 'pensativa',
          routedTo: 'cloud',
        },
        { type: 'USER_SAID', text: 'sigue', userId: 'u1' },
      );
      expect(result.thinking).toBe(true);
      expect(result.emotion).toBe('pensativa');
      expect(result.routedTo).toBe('cloud');
    });

    it('mensajes consecutivos se acumulan en orden', () => {
      let state: CompanionState = baseState;
      state = companionReducer(state, { type: 'USER_SAID', text: 'uno', userId: 'u1' });
      state = companionReducer(state, { type: 'USER_SAID', text: 'dos', userId: 'u1' });
      expect(state.history).toHaveLength(2);
      expect(state.history[0]?.text).toBe('uno');
      expect(state.history[1]?.text).toBe('dos');
    });
  });

  describe('ROUTED', () => {
    it('guarda el modelo sin activar pensando', () => {
      const result = companionReducer(baseState, { type: 'ROUTED', tier: 'cloud' });
      expect(result.thinking).toBe(false);
      expect(result.routedTo).toBe('cloud');
    });
  });

  describe('SHIRO_REPLY', () => {
    it('guarda el origen y disparo si llegan y omite las claves si faltan', () => {
      const action = {
        type: 'SHIRO_REPLY',
        text: 'hola',
        emotion: 'neutral',
        latencyMs: 0,
      } as const;
      const trigger = { sense: 'app', kind: 'greeting' } as const;
      const own = companionReducer(baseState, { ...action, origin: 'shiro', trigger });
      expect(own.history[0]).toMatchObject({ origin: 'shiro', trigger });
      const ordinary = companionReducer(baseState, action);
      expect(ordinary.history[0]).not.toHaveProperty('origin');
      expect(ordinary.history[0]).not.toHaveProperty('trigger');
    });

    it('apaga thinking, activa speaking, actualiza emotion/subtitle, añade al historial', () => {
      const result = companionReducer(
        { ...baseState, thinking: true, routedTo: 'local' },
        {
          type: 'SHIRO_REPLY',
          text: 'hola tú',
          emotion: 'divertida',
          tier: 'local',
          latencyMs: 740,
        },
      );
      expect(result.thinking).toBe(false);
      expect(result.speaking).toBe(true);
      expect(result.emotion).toBe('divertida');
      expect(result.subtitle).toBe('hola tú');
      expect(result.history).toHaveLength(1);
      const msg = result.history[0];
      expect(msg?.role).toBe('shiro');
      expect(msg?.text).toBe('hola tú');
      expect(msg?.emotion).toBe('divertida');
      expect(msg?.tier).toBe('local');
      expect(msg?.latencyMs).toBe(740);
    });
  });

  describe('SPEAK_END', () => {
    it('apaga speaking y limpia subtitle, mantiene emotion', () => {
      const result = companionReducer(
        { ...baseState, speaking: true, subtitle: 'hola', emotion: 'divertida' },
        { type: 'SPEAK_END' },
      );
      expect(result.speaking).toBe(false);
      expect(result.subtitle).toBe('');
      expect(result.emotion).toBe('divertida'); // emoción se mantiene hasta nueva reply
    });
  });

  describe('SET_EMOTION', () => {
    it('cambia la emoción sin tocar el resto', () => {
      const result = companionReducer(
        { ...baseState, speaking: true },
        { type: 'SET_EMOTION', emotion: 'pensativa' },
      );
      expect(result.emotion).toBe('pensativa');
      expect(result.speaking).toBe(true);
    });
  });

  describe('MEMORY_CLEARED', () => {
    const history = [
      { role: 'user' as const, text: 'ayer', timestamp: '2026-11-27T20:00:00.000Z' },
      { role: 'shiro' as const, text: 'hoy temprano', timestamp: '2026-11-28T05:00:00.000Z' },
      { role: 'user' as const, text: 'hoy tarde', timestamp: '2026-11-28T18:00:00.000Z' },
    ];

    it('con «since» quita del chat los mensajes desde ese instante, incluido', () => {
      const result = companionReducer(
        { ...baseState, history },
        { type: 'MEMORY_CLEARED', since: '2026-11-28T05:00:00.000Z' },
      );
      expect(result.history.map((m) => m.text)).toEqual(['ayer']);
    });

    it('sin «since» vacía el chat', () => {
      const result = companionReducer({ ...baseState, history }, { type: 'MEMORY_CLEARED' });
      expect(result.history).toEqual([]);
    });

    it('compara instantes, no textos: vale otra zona horaria', () => {
      const result = companionReducer(
        { ...baseState, history },
        { type: 'MEMORY_CLEARED', since: '2026-11-28T00:00:00-05:00' },
      );
      expect(result.history.map((m) => m.text)).toEqual(['ayer']);
    });

    it('no toca lo demás: Shiro puede estar hablando', () => {
      const result = companionReducer(
        { ...baseState, history, speaking: true, subtitle: 'sigo hablando' },
        { type: 'MEMORY_CLEARED' },
      );
      expect(result.speaking).toBe(true);
      expect(result.subtitle).toBe('sigo hablando');
    });

    it('con un «since» que no es una fecha no quita nada', () => {
      const result = companionReducer(
        { ...baseState, history },
        { type: 'MEMORY_CLEARED', since: 'ayer por la tarde' },
      );
      expect(result.history).toEqual(history);
    });

    it('un mensaje cuya fecha no se puede leer se queda: no se sabe si se borró', () => {
      const odd = { role: 'user' as const, text: 'sin fecha', timestamp: 'no es una fecha' };
      const result = companionReducer(
        { ...baseState, history: [...history, odd] },
        { type: 'MEMORY_CLEARED', since: '2026-11-28T05:00:00.000Z' },
      );
      expect(result.history.map((m) => m.text)).toEqual(['ayer', 'sin fecha']);
    });
  });

  describe('un borrado pedido y sin confirmar', () => {
    const history = [
      { role: 'user' as const, text: 'ayer', timestamp: '2026-11-27T20:00:00.000Z' },
      { role: 'user' as const, text: 'hoy', timestamp: '2026-11-28T18:00:00.000Z' },
    ];
    const snapshot = [
      {
        id: 'a',
        role: 'user' as const,
        text: 'ayer',
        timestamp: '2026-11-27T20:00:00.000Z',
        userId: 'me',
      },
    ];

    it('si se pidió borrar y no llegó la respuesta, el chat se queda con lo que diga la memoria al reconectar', () => {
      // Se cayó la conexión entre el borrado y su confirmación: el chat no
      // sabe qué se borró. La instantánea de la reconexión sí.
      const sent = companionReducer({ ...baseState, history }, { type: 'MEMORY_CLEAR_SENT' });

      const result = companionReducer(sent, { type: 'HYDRATE_FROM_MEMORY', entries: snapshot });

      expect(result.history.map((m) => m.text)).toEqual(['ayer']);
    });

    it('la instantánea solo sustituye al chat una vez', () => {
      const sent = companionReducer({ ...baseState, history }, { type: 'MEMORY_CLEAR_SENT' });
      const once = companionReducer(sent, { type: 'HYDRATE_FROM_MEMORY', entries: snapshot });

      const twice = companionReducer(once, { type: 'HYDRATE_FROM_MEMORY', entries: [] });

      expect(twice.history.map((m) => m.text)).toEqual(['ayer']);
    });

    it.each([
      ['llegó la confirmación', { type: 'MEMORY_CLEARED', since: '2026-11-29T00:00:00.000Z' }],
      ['el servidor lo rechazó sin borrar', { type: 'MEMORY_CLEAR_REJECTED' }],
    ] as const)('si %s, una instantánea posterior no toca el chat', (_name, answer) => {
      const sent = companionReducer({ ...baseState, history }, { type: 'MEMORY_CLEAR_SENT' });
      const answered = companionReducer(sent, answer);

      const result = companionReducer(answered, { type: 'HYDRATE_FROM_MEMORY', entries: snapshot });

      expect(result.history.map((m) => m.text)).toEqual(['ayer', 'hoy']);
    });
  });

  describe('HYDRATE_FROM_MEMORY', () => {
    it('recupera el origen propio y solo los disparos válidos', () => {
      const assistant = {
        role: 'assistant' as const,
        text: 'hola',
        timestamp: '2026-05-30T12:00:05.000Z',
        userId: 'me',
      };
      const trigger = { sense: 'clock', kind: 'silence' };
      const result = companionReducer(baseState, {
        type: 'HYDRATE_FROM_MEMORY',
        entries: [
          { ...assistant, id: '1', metadata: { origin: 'shiro', trigger } },
          {
            ...assistant,
            id: '2',
            metadata: { origin: 'shiro', trigger: { sense: 'app', kind: 'new' } },
          },
          { ...assistant, id: '3', metadata: { origin: 'user' } },
        ],
      });
      expect(result.history[0]).toMatchObject({ origin: 'shiro', trigger });
      expect(result.history[1]).toHaveProperty('origin', 'shiro');
      expect(result.history[1]).not.toHaveProperty('trigger');
      expect(result.history[2]).not.toHaveProperty('origin');
      expect(result.history[2]).not.toHaveProperty('trigger');
    });

    const entries = [
      {
        id: 'm1',
        role: 'user' as const,
        text: 'hola Shiro',
        timestamp: '2026-05-30T12:00:00.000Z',
        userId: 'pipe',
      },
      {
        id: 'm2',
        role: 'assistant' as const,
        text: '¡hola Pipe!',
        timestamp: '2026-05-30T12:00:05.000Z',
        userId: 'pipe',
        metadata: { emotion: 'divertida', tier: 'local', latencyMs: 740 },
      },
    ];

    it('rellena el historial mapeando role y desempacando metadata', () => {
      const result = companionReducer(baseState, {
        type: 'HYDRATE_FROM_MEMORY',
        entries,
      });
      expect(result.history).toHaveLength(2);
      expect(result.history[0]).toEqual({
        role: 'user',
        text: 'hola Shiro',
        timestamp: '2026-05-30T12:00:00.000Z',
        // En la memoria, el mensaje del dueño se guarda con el id de su turno.
        turnId: 'm1',
      });
      expect(result.history[1]).toEqual({
        role: 'shiro',
        text: '¡hola Pipe!',
        timestamp: '2026-05-30T12:00:05.000Z',
        emotion: 'divertida',
        tier: 'local',
        latencyMs: 740,
      });
    });

    it('es idempotente: si ya hay historial, ignora el snapshot', () => {
      const stateConHistorial: CompanionState = {
        ...baseState,
        history: [{ role: 'user', text: 'previo', timestamp: '2026-05-30T11:00:00.000Z' }],
      };
      const result = companionReducer(stateConHistorial, {
        type: 'HYDRATE_FROM_MEMORY',
        entries,
      });
      expect(result.history).toBe(stateConHistorial.history);
    });

    it('acepta entries vacío sin tocar el state', () => {
      const result = companionReducer(baseState, {
        type: 'HYDRATE_FROM_MEMORY',
        entries: [],
      });
      expect(result.history).toEqual([]);
    });

    describe('las acciones guardadas', () => {
      const timestamp = '2026-05-30T12:00:03.000Z';
      const tool = (metadata?: Record<string, unknown>) => ({
        id: 'tool-1',
        role: 'tool' as const,
        text: 'Ejecuté fs:read con {"path":"a.txt"}',
        timestamp,
        userId: 'pipe',
        ...(metadata === undefined ? {} : { metadata }),
      });
      const report = { toolId: 'fs:read', subject: 'a.txt', ok: true, approved: null };
      const hydrate = (list: MemoryEntry[]): CompanionState =>
        companionReducer(baseState, { type: 'HYDRATE_FROM_MEMORY', entries: list });

      it('no son mensajes: cuelgan del mensaje que las pidió', () => {
        const { history } = hydrate([entries[0]!, tool({ kind: 'tool', ...report }), entries[1]!]);
        expect(history.map((m) => m.role)).toEqual(['user', 'shiro']);
        expect(history[0]?.actions).toEqual([{ ...report, timestamp }]);
      });

      it.each([
        ['sin metadata, de un servidor anterior o de self-dev', undefined],
        ['con una forma rara', { toolId: 7, ok: 'sí', approved: null }],
        ['sin decir cómo acabó', { toolId: 'fs:read', approved: null }],
      ])('%s, no se cuenta', (_what, metadata) => {
        const { history } = hydrate([entries[0]!, tool(metadata), entries[1]!]);
        expect(history).toHaveLength(2);
        expect(history[0]).not.toHaveProperty('actions');
      });

      it('si el mensaje que la pidió se quedó fuera del historial, tampoco', () => {
        expect(hydrate([tool({ ...report }), entries[1]!]).history).toHaveLength(1);
      });

      it('borrar la memoria desde una hora quita también las acciones de después', () => {
        const state = companionReducer(hydrate([entries[0]!, tool({ ...report })]), {
          type: 'MEMORY_CLEARED',
          since: '2026-05-30T12:00:01.000Z',
        });
        expect(state.history).toHaveLength(1);
        expect(state.history[0]?.actions).toEqual([]);
      });
    });

    it('no inyecta emotion/tier/latencyMs en mensajes de role user', () => {
      const userEntry = {
        id: 'mu',
        role: 'user' as const,
        text: 'eh',
        timestamp: '2026-05-30T12:00:00.000Z',
        userId: 'pipe',
        metadata: { emotion: 'pensativa' }, // ruido — no debe colarse
      };
      const result = companionReducer(baseState, {
        type: 'HYDRATE_FROM_MEMORY',
        entries: [userEntry],
      });
      expect(result.history[0]?.emotion).toBeUndefined();
      expect(result.history[0]?.tier).toBeUndefined();
    });
  });

  describe('ACTIVITY_CHANGED (ADR 0037 §6)', () => {
    const said = {
      role: 'user' as const,
      text: 'Mi clave es tulipán',
      timestamp: '2026-12-08T10:00:00.000Z',
    };

    it('parte sin anuncio y guarda el modo y el ámbito que manda el servidor', () => {
      expect(baseState.activity).toBeNull();
      const result = companionReducer(baseState, {
        type: 'ACTIVITY_CHANGED',
        mode: 'gaming',
        scope: 'private',
      });
      expect(result.activity).toEqual({ mode: 'gaming', scope: 'private' });
    });

    it('al pasar a público quita de la vista el historial y lo que se estaba diciendo', () => {
      const talking: CompanionState = {
        ...baseState,
        activity: { mode: 'none', scope: 'private' },
        history: [said],
        speaking: true,
        speakingTurnId: 't1',
        speakingAudioId: 'a1',
        subtitle: 'Tu clave es tulipán',
        sttLive: 'mi cla',
      };
      const result = companionReducer(talking, {
        type: 'ACTIVITY_CHANGED',
        mode: 'streaming',
        scope: 'public',
      });
      expect(result).toEqual({ ...baseState, activity: { mode: 'streaming', scope: 'public' } });
    });

    it('el primer anuncio, si ya es público, también vacía el chat', () => {
      const result = companionReducer(
        { ...baseState, history: [said] },
        { type: 'ACTIVITY_CHANGED', mode: 'streaming', scope: 'public' },
      );
      expect(result.history).toEqual([]);
    });

    it('un anuncio que no pasa a público deja el chat como está', () => {
      const chatting: CompanionState = {
        ...baseState,
        activity: { mode: 'streaming', scope: 'public' },
        historyScope: 'public',
        history: [said],
        subtitle: 'Hola, chat',
      };
      const repeated = companionReducer(chatting, {
        type: 'ACTIVITY_CHANGED',
        mode: 'streaming',
        scope: 'public',
      });
      expect(repeated).toEqual(chatting);
      // De vuelta en privado, lo público sigue a la vista hasta que llega el historial.
      const back = companionReducer(chatting, {
        type: 'ACTIVITY_CHANGED',
        mode: 'none',
        scope: 'private',
      });
      expect(back).toEqual({ ...chatting, activity: { mode: 'none', scope: 'private' } });
    });
  });

  describe('HYDRATE_FROM_MEMORY con ámbito (ADR 0037 §10)', () => {
    const entry = (id: string, text: string) => ({
      id,
      role: 'user' as const,
      text,
      timestamp: '2026-12-08T10:00:00.000Z',
      userId: 'me',
    });
    const typed = { role: 'user' as const, text: 'Hola', timestamp: '2026-12-08T10:00:00.000Z' };
    const texts = (state: CompanionState) => state.history.map(({ text }) => text);

    it('el historial de otro ámbito sustituye al que hay; otro del mismo, no', () => {
      const inPublic: CompanionState = {
        ...baseState,
        activity: { mode: 'streaming', scope: 'public' },
        history: [typed],
      };
      const result = companionReducer(inPublic, {
        type: 'HYDRATE_FROM_MEMORY',
        entries: [entry('1', 'Hola, chat')],
        scope: 'public',
      });
      expect(texts(result)).toEqual(['Hola, chat']);
      expect(result.historyScope).toBe('public');

      const again = companionReducer(result, {
        type: 'HYDRATE_FROM_MEMORY',
        entries: [entry('2', 'Otra cosa')],
        scope: 'public',
      });
      expect(again.history).toBe(result.history);
    });

    it('al volver a privado, el historial privado sustituye a lo público', () => {
      const back: CompanionState = {
        ...baseState,
        activity: { mode: 'none', scope: 'private' },
        historyScope: 'public',
        history: [typed],
      };
      const result = companionReducer(back, {
        type: 'HYDRATE_FROM_MEMORY',
        entries: [entry('1', 'Mi clave es tulipán'), entry('2', 'Hola, chat')],
        scope: 'private',
      });
      expect(texts(result)).toEqual(['Mi clave es tulipán', 'Hola, chat']);
      expect(result.historyScope).toBe('private');
    });

    it('un historial que no es del ámbito anunciado se ignora', () => {
      const inPublic: CompanionState = {
        ...baseState,
        activity: { mode: 'streaming', scope: 'public' },
      };
      const result = companionReducer(inPublic, {
        type: 'HYDRATE_FROM_MEMORY',
        entries: [entry('1', 'Mi clave es tulipán')],
        scope: 'private',
      });
      expect(result).toBe(inPublic);
    });
  });

  describe('INITIATIVE_CHANGED', () => {
    it('parte sin anuncio y guarda el nivel y el tope que manda el servidor', () => {
      expect(baseState.initiative).toBeNull();
      const result = companionReducer(baseState, {
        type: 'INITIATIVE_CHANGED',
        level: 'normal',
        capReached: true,
      });
      expect(result.initiative).toEqual({ level: 'normal', capReached: true });
    });
  });

  it('guarda la lista de apuntes anunciada por el servidor', () => {
    expect(baseState.notes).toBeNull();
    const notes = [note];
    expect(companionReducer(baseState, { type: 'NOTES_REPORTED', notes }).notes).toBe(notes);
  });

  describe('RESET', () => {
    it('vuelve al state inicial, salvo el nivel de iniciativa que anunció el servidor', () => {
      const result = companionReducer(
        {
          ...baseState,
          listening: true,
          initiative: { level: 'high', capReached: true },
          thinking: true,
          emotion: 'molesta',
          history: [{ role: 'user', text: 'hi', timestamp: '2026-01-01T00:00:00Z' }],
        },
        { type: 'RESET' },
      );
      expect(result).toEqual({
        ...INITIAL_STATE,
        initiative: { level: 'high', capReached: true },
      });
    });

    it('conserva el modo de actividad anunciado', () => {
      const announced = companionReducer(baseState, {
        type: 'ACTIVITY_CHANGED',
        mode: 'streaming',
        scope: 'public',
      });
      expect(companionReducer(announced, { type: 'RESET' }).activity).toEqual({
        mode: 'streaming',
        scope: 'public',
      });
    });

    it('conserva los apuntes anunciados al reiniciar la conversación', () => {
      const notes = [note];
      const reported = companionReducer(baseState, { type: 'NOTES_REPORTED', notes });
      expect(companionReducer(reported, { type: 'RESET' }).notes).toBe(notes);
    });
  });

  describe('flujo completo (integración del reducer)', () => {
    it('simula una conversación completa de turno', () => {
      let state: CompanionState = INITIAL_STATE;

      state = companionReducer(state, { type: 'LISTEN_START' });
      expect(state.listening).toBe(true);

      state = companionReducer(state, { type: 'STT_PARTIAL', text: 'hola' });
      expect(state.sttLive).toBe('hola');

      state = companionReducer(state, { type: 'STT_PARTIAL', text: 'hola shiro' });
      expect(state.sttLive).toBe('hola shiro');

      state = companionReducer(state, {
        type: 'STT_FINAL',
        text: 'hola shiro',
        userId: 'me',
      });
      expect(state.listening).toBe(false);
      // STT_FINAL solo cierra la captura; el historial aún está vacío.
      expect(state.history).toHaveLength(0);

      // El siguiente evento por el bus sería `user:message` (lo emite el
      // cliente tras tipear o tras stt:transcribed). El reducer lo recibe
      // como USER_SAID.
      state = companionReducer(state, {
        type: 'USER_SAID',
        text: 'hola shiro',
        userId: 'me',
      });
      expect(state.history).toHaveLength(1);
      expect(state.history[0]?.role).toBe('user');

      state = companionReducer(state, { type: 'TURN_ACCEPTED', turnId: 't1' });
      expect(state.thinking).toBe(true);

      state = companionReducer(state, {
        type: 'SHIRO_REPLY',
        text: '¡hola!',
        turnId: 't1',
        emotion: 'divertida',
        tier: 'local',
        latencyMs: 500,
      });
      expect(state.thinking).toBe(false);
      expect(state.speaking).toBe(true);
      expect(state.emotion).toBe('divertida');

      state = companionReducer(state, { type: 'SPEAK_END' });
      expect(state.speaking).toBe(false);
      expect(state.subtitle).toBe('');
      expect(state.emotion).toBe('divertida'); // persiste
      expect(state.history).toHaveLength(2);
    });
  });
});

describe('companionReducer — conexión (P-07a)', () => {
  it('CONNECTION_LOST resetea thinking, listening, speaking, sttLive y subtitle y conserva history', () => {
    const busy: CompanionState = {
      ...INITIAL_STATE,
      thinking: true,
      listening: true,
      speaking: true,
      sttLive: 'hola',
      subtitle: 'respondiendo',
      history: [{ role: 'user', text: 'hola', timestamp: '2026-11-13T00:00:00.000Z' }],
    };
    const next = companionReducer(busy, { type: 'CONNECTION_LOST' });
    expect(next.thinking).toBe(false);
    expect(next.listening).toBe(false);
    expect(next.speaking).toBe(false);
    expect(next.sttLive).toBe('');
    expect(next.subtitle).toBe('');
    expect(next.history).toEqual(busy.history);
  });

  it('LISTEN_END apaga listening y limpia sttLive sin tocar thinking', () => {
    const next = companionReducer(
      { ...INITIAL_STATE, listening: true, sttLive: 'a medias', thinking: true },
      { type: 'LISTEN_END' },
    );
    expect(next.listening).toBe(false);
    expect(next.sttLive).toBe('');
    expect(next.thinking).toBe(true);
  });
});

describe('companionReducer — lo que cuelga de un mensaje (RD-4)', () => {
  const cloudAuth = { reason: 'auth', tier: 'cloud' } as const;
  const localDown = { reason: 'unavailable', tier: 'local' } as const;
  const run = (actions: CompanionAction[], state = baseState): CompanionState =>
    actions.reduce(companionReducer, state);
  const asked = (turnId = 't1'): CompanionAction[] => [
    { type: 'USER_SAID', text: 'hola', userId: 'me', messageId: `m-${turnId}` },
    { type: 'TURN_ACCEPTED', turnId, messageId: `m-${turnId}` },
  ];
  const reply = (over: Partial<Extract<CompanionAction, { type: 'SHIRO_REPLY' }>> = {}) =>
    ({
      type: 'SHIRO_REPLY',
      text: 'respondo',
      emotion: 'neutral',
      tier: 'local',
      latencyMs: 10,
      turnId: 't1',
      ...over,
    }) as const;

  it('un fallo se apunta en el mensaje de su turno, una vez y en orden', () => {
    const state = run([
      ...asked('t1'),
      ...asked('t2'),
      { type: 'TURN_FAILED', ...cloudAuth, turnId: 't1' },
      { type: 'TURN_FAILED', ...cloudAuth, turnId: 't1' },
      { type: 'TURN_FAILED', ...localDown, turnId: 't1' },
    ]);
    expect(state.history.map(({ failures }) => failures)).toEqual([
      [cloudAuth, localDown],
      undefined,
    ]);
  });

  it('se queda ahí: ni la respuesta, ni el turno siguiente, ni una caída lo borran', () => {
    const state = run([
      ...asked(),
      { type: 'TURN_FAILED', ...cloudAuth, turnId: 't1' },
      reply(),
      { type: 'LISTEN_START' },
      ...asked('t2'),
      { type: 'CONNECTION_LOST' },
    ]);
    expect(state.history[0]?.failures).toEqual([cloudAuth]);
  });

  it('un fallo de un turno que este cliente no tiene no se le cuelga a otro', () => {
    const state = run([...asked(), { type: 'TURN_FAILED', ...cloudAuth, turnId: 'ajeno' }]);
    expect(state.history[0]).not.toHaveProperty('failures');
  });

  it('un turno que acaba fallido sin decir por qué también se cuenta, y deja de pensar', () => {
    const state = run([...asked(), { type: 'TURN_ENDED', turnId: 't1', outcome: 'failed' }]);
    expect(state.thinking).toBe(false);
    expect(state.history[0]?.failures).toEqual([{ reason: 'unknown', tier: 'local' }]);
  });

  it('si ya se sabía por qué, no se añade otro motivo; y uno que acaba bien no falla', () => {
    const failed = run([
      ...asked(),
      { type: 'TURN_FAILED', ...localDown, turnId: 't1' },
      { type: 'TURN_ENDED', turnId: 't1', outcome: 'failed' },
    ]);
    expect(failed.history[0]?.failures).toEqual([localDown]);
    const fine = run([...asked(), { type: 'TURN_ENDED', turnId: 't1', outcome: 'replied' }]);
    expect(fine.history[0]).not.toHaveProperty('failures');
  });

  const report = { toolId: 'fs:read', subject: 'a.txt', ok: true, approved: null } as const;

  it('una acción se apunta en el mensaje que la pidió, con su hora', () => {
    const state = run([
      ...asked('t1'),
      ...asked('t2'),
      { type: 'TOOL_REPORTED', turnId: 't1', report },
      { type: 'TOOL_REPORTED', turnId: 'ajeno', report },
    ]);
    expect(state.history).toHaveLength(2);
    expect(state.history[0]?.actions).toEqual([
      { ...report, timestamp: expect.any(String) as string },
    ]);
    expect(state.history[1]).not.toHaveProperty('actions');
  });

  it('la voz cortada se apunta en el mensaje que sonaba, no en el último', () => {
    const state = run([
      reply({ text: 'esta suena' }),
      { type: 'USER_SAID', text: 'hola', userId: 'me' },
      { type: 'VOICE_CUT' },
      { type: 'CONNECTION_LOST' },
    ]);
    expect(state.history.map(({ voiceCut }) => voiceCut)).toEqual([true, undefined]);
  });

  it('repetir en voz vuelve a hablar con ese texto, y la marca de cortada se va con la voz', () => {
    const cut = run([reply(), { type: 'VOICE_CUT' }, { type: 'CONNECTION_LOST' }]);
    const again = run([{ type: 'VOICE_REPEATED', turnId: 'r1', text: 'respondo' }], cut);
    expect(again).toMatchObject({ speaking: true, speakingTurnId: 'r1', subtitle: 'respondo' });
    expect(again.history).toHaveLength(1);
    // Pedirlo no es oírlo: si no hay voz, sigue a medias.
    expect(again.history[0]?.voiceCut).toBe(true);
    const voiceless = run([{ type: 'SPEAK_END', turnId: 'r1' }], again);
    expect(voiceless.speaking).toBe(false);
    expect(voiceless.history[0]?.voiceCut).toBe(true);

    // Ni si llega y no se puede reproducir, ni si la que suena es otra.
    const ready = run([{ type: 'AUDIO_READY', turnId: 'r1', audioId: 'a1' }], again);
    expect(ready.history[0]?.voiceCut).toBe(true);
    expect(run([{ type: 'VOICE_STARTED', audioId: 'otro' }], ready)).toBe(ready);

    const heard = run([{ type: 'VOICE_STARTED', audioId: 'a1' }], ready);
    expect(heard.history[0]).not.toHaveProperty('voiceCut');
    const ended = run([{ type: 'SPEAK_END', audioId: 'a1' }], heard);
    expect(ended).toMatchObject({ speaking: false, subtitle: '' });
  });
});

describe('companionReducer — volver tras un corte (RD-4)', () => {
  const at = '2026-12-25T20:00:00.000Z';
  const run = (actions: CompanionAction[], state = baseState): CompanionState =>
    actions.reduce(companionReducer, state);
  const asked = (turnId: string, text = turnId): CompanionAction[] => [
    { type: 'USER_SAID', text, userId: 'me', messageId: `m-${turnId}` },
    { type: 'TURN_ACCEPTED', turnId, messageId: `m-${turnId}` },
  ];
  const entry = (over: Partial<MemoryEntry>): MemoryEntry => ({
    id: 'x',
    role: 'user',
    text: 'hola',
    timestamp: at,
    userId: 'me',
    ...over,
  });
  const question = (turnId: string): MemoryEntry => entry({ id: turnId, text: turnId });
  const answer = (turnId: string, text = `a ${turnId}`): MemoryEntry =>
    entry({ id: `r-${turnId}`, role: 'assistant', text, metadata: { tier: 'local', turnId } });
  const action = (id: string): MemoryEntry =>
    entry({
      id,
      role: 'tool',
      text: '',
      metadata: { kind: 'tool', toolId: 'fs:read', subject: id, ok: true, approved: null },
    });
  const back = (entries: MemoryEntry[], pendingTurnIds: string[] = []): CompanionAction => ({
    type: 'HYDRATE_FROM_MEMORY',
    entries,
    pendingTurnIds,
  });
  const cut: CompanionAction = { type: 'CONNECTION_LOST' };
  const cloudAuth = { reason: 'auth', tier: 'cloud' } as const;
  const texts = (state: CompanionState): string[] => state.history.map(({ text }) => text);

  it('hasta que el servidor lo cuente, no se sabe cómo acabó el turno', () => {
    const state = run([...asked('t1'), cut]);
    expect(state).toMatchObject({
      thinking: false,
      pendingTurnIds: [],
      interruptedTurnIds: ['t1'],
    });
    // Otro corte antes de saberlo no lo olvida.
    expect(run([cut], state).interruptedTurnIds).toEqual(['t1']);
  });

  it('si contestó durante el corte, la respuesta y lo que hizo aparecen, y el fallo se conserva', () => {
    const state = run([
      ...asked('t1'),
      { type: 'TURN_FAILED', turnId: 't1', ...cloudAuth },
      cut,
      back([question('t1'), action('a.txt'), answer('t1')]),
    ]);
    expect(texts(state)).toEqual(['t1', 'a t1']);
    expect(state.history[0]).toMatchObject({
      failures: [cloudAuth],
      actions: [{ subject: 'a.txt' }],
    });
    expect(state.history[1]).toMatchObject({ role: 'shiro', turnId: 't1', tier: 'local' });
    expect(state).toMatchObject({ interruptedTurnIds: [], thinking: false });
  });

  it('si sigue en marcha, vuelve a pensar y la respuesta entra como siempre', () => {
    const state = run([...asked('t1'), cut, back([question('t1')], ['t1'])]);
    expect(state).toMatchObject({
      thinking: true,
      pendingTurnIds: ['t1'],
      interruptedTurnIds: [],
    });
    expect(state.history[0]).not.toHaveProperty('failures');
  });

  it('si ya no sigue y no hay respuesta, cuenta como fallido', () => {
    const state = run([...asked('t1'), cut, back([question('t1')])]);
    expect(state.history[0]?.failures).toEqual([{ reason: 'unknown', tier: 'local' }]);
    // Si ya se sabía por qué, no se añade otro motivo.
    const known = run([
      ...asked('t1'),
      { type: 'TURN_FAILED', turnId: 't1', ...cloudAuth },
      cut,
      back([question('t1')]),
    ]);
    expect(known.history[0]?.failures).toEqual([cloudAuth]);
  });

  it('una respuesta que llegó en directo antes que el historial no se repite', () => {
    const state = run([
      ...asked('t1'),
      cut,
      { type: 'SHIRO_REPLY', text: 'a t1', emotion: 'neutral', latencyMs: 1, turnId: 't1' },
      // El servidor aún prepara la voz: para él, el turno sigue.
      back([question('t1'), answer('t1')], ['t1']),
    ]);
    expect(texts(state)).toEqual(['t1', 'a t1']);
    expect(state).toMatchObject({ speaking: true, thinking: false, pendingTurnIds: [] });
  });

  it('con dos turnos a medias, cada uno lo suyo', () => {
    const state = run([
      ...asked('t1'),
      ...asked('t2'),
      cut,
      back([question('t1'), answer('t1'), question('t2')], ['t2']),
    ]);
    expect(texts(state)).toEqual(['t1', 't2', 'a t1']);
    expect(state).toMatchObject({ thinking: true, pendingTurnIds: ['t2'] });
  });

  it('sin nada a medias, el historial que ya hay se queda como está', () => {
    const state = run([
      ...asked('t1'),
      { type: 'TURN_ENDED', turnId: 't1', outcome: 'silent' },
      cut,
    ]);
    expect(run([back([question('otro')])], state).history).toBe(state.history);
  });

  it('al abrir la app a mitad de un turno, lo sabe', () => {
    expect(run([back([question('t1')], ['t1'])])).toMatchObject({
      thinking: true,
      pendingTurnIds: ['t1'],
      history: [{ text: 't1', turnId: 't1' }],
    });
    // Con la respuesta ya dada, aunque la voz no haya salido, no.
    expect(run([back([question('t1'), answer('t1')], ['t1'])])).toMatchObject({
      thinking: false,
      pendingTurnIds: [],
    });
  });
});

describe('companionReducer — tiempos del turno (P-16)', () => {
  const reply = (turnId: string | undefined, text = 'hola') =>
    ({
      type: 'SHIRO_REPLY',
      text,
      emotion: 'neutral',
      tier: 'local',
      latencyMs: 900,
      ...(turnId !== undefined && { turnId }),
    }) as const;
  const measured = (turnId: string) =>
    ({
      type: 'TURN_MEASURED',
      turnId,
      stages: { route: 120, context: 35, llm: 745, persist: 2, tts: 410 },
      totalMs: 1_480,
    }) as const;

  it('apunta el tiempo hasta la voz y las etapas en la respuesta de ese turno', () => {
    const withReply = companionReducer(baseState, reply('t1'));

    const result = companionReducer(withReply, measured('t1'));

    const last = result.history.at(-1);
    expect(last?.voiceReadyMs).toBe(1_480);
    expect(last?.stages).toEqual(measured('t1').stages);
    // Lo demás del mensaje no cambia.
    expect(last?.text).toBe('hola');
    expect(last?.latencyMs).toBe(900);
  });

  it('con dos turnos solapados, cada medida va a su respuesta', () => {
    // La voz del turno A tarda; el turno B responde antes de que A termine.
    const withA = companionReducer(baseState, reply('a', 'respuesta A'));
    const withB = companionReducer(withA, reply('b', 'respuesta B'));

    const result = companionReducer(withB, measured('a'));

    expect(result.history.at(-2)?.voiceReadyMs).toBe(1_480);
    expect(result.history.at(-1)?.voiceReadyMs).toBeUndefined();
  });

  it('una medida de un turno que este cliente no vio no se cuelga de otra respuesta', () => {
    // Al reconectar a mitad de turno, o con el historial recién recuperado.
    const withOld = companionReducer(baseState, reply(undefined, 'de antes'));
    const withOther = companionReducer(withOld, reply('otro', 'de otro turno'));

    expect(companionReducer(withOther, measured('no-visto'))).toBe(withOther);
    expect(companionReducer(baseState, measured('no-visto'))).toBe(baseState);
  });

  it('no toca un mensaje del usuario que haya llegado después', () => {
    const withReply = companionReducer(baseState, reply('t1'));
    const withUser = companionReducer(withReply, {
      type: 'USER_SAID',
      text: 'otra cosa',
      userId: 'me',
    });

    const result = companionReducer(withUser, measured('t1'));

    expect(result.history.at(-1)?.role).toBe('user');
    expect(result.history.at(-1)?.voiceReadyMs).toBeUndefined();
    expect(result.history.at(-2)?.voiceReadyMs).toBe(1_480);
  });
});

describe('companionReducer — turnos y voz (ADR 0036)', () => {
  const reply = {
    type: 'SHIRO_REPLY',
    text: 'hola',
    emotion: 'neutral',
    latencyMs: 1,
    turnId: 't1',
  } as const;

  it('CONNECTION_LOST olvida los turnos pendientes: al volver no hay «pensando» de un turno muerto', () => {
    let state = companionReducer(INITIAL_STATE, { type: 'TURN_ACCEPTED', turnId: 't1' });
    state = companionReducer(state, { type: 'TURN_ACCEPTED', turnId: 't2' });
    expect(state.thinking).toBe(true);

    state = companionReducer(state, { type: 'CONNECTION_LOST' });
    expect(state.pendingTurnIds).toEqual([]);
    expect(state.thinking).toBe(false);

    // Una voz que acabe después no resucita el «pensando».
    state = companionReducer(state, { type: 'SPEAK_END' });
    expect(state.thinking).toBe(false);
  });

  it('si el fin de un audio llega antes que el propio audio, la voz acaba al llegar este', () => {
    let state = companionReducer(INITIAL_STATE, reply);
    state = companionReducer(state, { type: 'SPEAK_END', audioId: 'a1' });
    expect(state.speaking).toBe(true);

    state = companionReducer(state, { type: 'AUDIO_READY', turnId: 't1', audioId: 'a1' });
    expect(state.speaking).toBe(false);
    expect(state.subtitle).toBe('');
  });

  it('el fin de otro audio no saca de «hablando»', () => {
    let state = companionReducer(INITIAL_STATE, reply);
    state = companionReducer(state, { type: 'AUDIO_READY', turnId: 't1', audioId: 'a1' });
    state = companionReducer(state, { type: 'SPEAK_END', audioId: 'otro' });
    expect(state.speaking).toBe(true);

    state = companionReducer(state, { type: 'SPEAK_END', audioId: 'a1' });
    expect(state.speaking).toBe(false);
  });

  it('un turno que se quedó sin voz no calla a otro que está sonando', () => {
    let state = companionReducer(INITIAL_STATE, reply);
    state = companionReducer(state, { type: 'AUDIO_READY', turnId: 't1', audioId: 'a1' });
    expect(companionReducer(state, { type: 'SPEAK_END', turnId: 'otro' })).toBe(state);
    expect(companionReducer(state, { type: 'SPEAK_END', turnId: 't1' }).speaking).toBe(false);
  });

  it('con un turno esperando, el fin de la voz vuelve a «pensando»', () => {
    let state = companionReducer(INITIAL_STATE, { type: 'TURN_ACCEPTED', turnId: 't1' });
    state = companionReducer(state, { type: 'TURN_ACCEPTED', turnId: 't2' });
    state = companionReducer(state, reply);
    expect(state.thinking).toBe(false);

    state = companionReducer(state, { type: 'SPEAK_END' });
    expect(state.thinking).toBe(true);
    expect(state.pendingTurnIds).toEqual(['t2']);
  });
});

describe('LIVE_CHANGED', () => {
  const report = {
    enabled: true,
    channel: { id: 'twitch', state: 'connected' as const, messagesPerMinute: 3 },
  };
  const state = companionReducer(baseState, { type: 'LIVE_CHANGED', report });

  it('guarda lo último que anunció el servidor, y cada anuncio sustituye al anterior', () => {
    expect(baseState.live).toBeNull();
    expect(state.live).toEqual(report);
    const off = companionReducer(state, { type: 'LIVE_CHANGED', report: { enabled: false } });
    expect(off.live).toEqual({ enabled: false });
  });

  it('al caerse la conexión lo olvida, y al reiniciar la conversación lo conserva', () => {
    expect(companionReducer(state, { type: 'CONNECTION_LOST' }).live).toBeNull();
    expect(companionReducer(state, { type: 'RESET' }).live).toEqual(report);
  });
});

describe('SENSE_CHANGED', () => {
  const facts = { active: true, idle_minutes: 0, program: 'Visual Studio Code', kind: 'work' };
  const computer = { id: 'computer', status: 'ok' as const, facts };
  const sensed = (state: CompanionState, report: SenseReport): CompanionState =>
    companionReducer(state, { type: 'SENSE_CHANGED', report });

  it('guarda lo que el servidor anuncia de cada sentido, en el orden en que llegan', () => {
    expect(baseState.senses).toEqual([]);
    const mail = { id: 'mail', status: 'unknown' as const };
    expect(sensed(sensed(baseState, computer), mail).senses).toEqual([computer, mail]);
  });

  it('un anuncio sustituye al anterior del mismo sentido: sin datos, borra los que había', () => {
    const hidden = { id: 'computer', status: 'ok' as const };
    const mail = { id: 'mail', status: 'unknown' as const };
    const state = sensed(sensed(sensed(baseState, computer), mail), hidden);
    expect(state.senses).toEqual([hidden, mail]);
    expect(state.senses[0]).not.toHaveProperty('facts');
  });

  it('no guarda más sentidos de la cuenta, pero sigue al día con los que tiene', () => {
    let state = baseState;
    for (let i = 0; i < MAX_SENSES + 5; i += 1) {
      state = sensed(state, { id: `s${String(i)}`, status: 'ok' });
    }
    expect(state.senses).toHaveLength(MAX_SENSES);
    expect(sensed(state, { id: 's0', status: 'failing' }).senses[0]).toEqual({
      id: 's0',
      status: 'failing',
    });
  });

  it('al caerse la conexión los olvida: el servidor los anuncia otra vez al volver', () => {
    const state = sensed(baseState, computer);
    expect(companionReducer(state, { type: 'CONNECTION_LOST' }).senses).toEqual([]);
  });

  it('al reiniciar la conversación los conserva', () => {
    const state = sensed(baseState, computer);
    expect(companionReducer(state, { type: 'RESET' }).senses).toEqual([computer]);
  });
});
