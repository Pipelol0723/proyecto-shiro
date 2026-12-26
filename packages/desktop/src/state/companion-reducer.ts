/**
 * Reducer del state del companion — alimentado por eventos del EventBus.
 *
 * Patrón: el cliente mantiene una "vista" del estado del companion
 * (qué emoción tiene, si está hablando, historial de conversación).
 * Los eventos del bus producen actions; el reducer las aplica.
 *
 * **Pure function** — sin side effects. El wiring del bus al reducer
 * vive en `useCompanionState` (hook aparte). Esto permite tests
 * unitarios triviales del reducer.
 *
 * Ver ADR 0010 (wiring cliente↔core) y `docs/architecture.md`
 * (sección Mapeo state ↔ EventBus).
 */

import {
  isTurnTrigger,
  type Emotion,
  type EventMap,
  type ActivityMode,
  type InitiativeLevel,
  type MemoryEntry,
  type MemoryScope,
  type Note,
  type ToolReport,
  type TurnFailureReason,
  type TurnOrigin,
  type TurnOutcome,
  type TurnTrigger,
} from '@proyecto-shiro/core';
import type { LiveReport } from './live-report';
import { MAX_SENSES, type SenseReport } from './sense-report';
import { readToolReport, type ToolAction } from './tool-action';

export type { ToolAction } from './tool-action';

export type LLMTier = 'local' | 'cloud';

export interface CompanionMessage {
  role: 'user' | 'shiro';
  text: string;
  /** ISO timestamp del momento de añadir el mensaje al historial. */
  timestamp: string;
  /** Solo en mensajes de Shiro. */
  emotion?: Emotion;
  tier?: LLMTier;
  /** Enlaza el mensaje del dueño con su aceptación. */
  messageId?: string;
  /** Compartido por el mensaje aceptado y su respuesta. */
  turnId?: string;
  /** De quién fue el turno, si se sabe. */
  origin?: TurnOrigin;
  /** Solo en lo que Shiro dijo por su cuenta: qué lo disparó. */
  trigger?: TurnTrigger;
  /** ms hasta que llegó el texto de la respuesta. */
  latencyMs?: number;
  /** ms hasta que la voz de la respuesta quedó lista (`turn:measured`). */
  voiceReadyMs?: number;
  /** ms por etapa del turno (`turn:measured`). */
  stages?: TurnStages;
  /** Solo en mensajes del dueño: lo que Shiro hizo con herramientas para contestarlo. */
  actions?: ToolAction[];
  /** Solo en mensajes del dueño: los modelos que no pudieron contestarlo. */
  failures?: TurnFailure[];
  /**
   * Solo en mensajes de Shiro: se cayó la conexión mientras lo decía. Se quita
   * cuando vuelve a sonar.
   */
  voiceCut?: true;
}

/** Lo que tardó cada etapa de un turno, como llega en `turn:measured`. */
export type TurnStages = EventMap['turn:measured']['stages'];

/** Un modelo que no pudo contestar a un mensaje (`llm:failed`). */
export interface TurnFailure {
  reason: TurnFailureReason;
  tier: LLMTier;
}

export interface CompanionState {
  /** Emoción actual del avatar/orbe. */
  emotion: Emotion;
  /** ¿El TTS está reproduciendo? */
  speaking: boolean;
  /** ¿El micrófono está activo capturando? */
  listening: boolean;
  /** ¿El router/LLM está procesando? */
  thinking: boolean;
  pendingTurnIds: string[];
  /**
   * Turnos que estaban a medias al caerse la conexión. No se sabe cómo
   * acabaron hasta que el servidor lo cuenta al volver (`memory:snapshot`).
   */
  interruptedTurnIds: string[];
  speakingTurnId: string | null;
  speakingAudioId: string | null;
  /** Un cliente silenciado puede anunciar el fin dentro de la entrega de `tts:audio`. */
  earlyAudioEndId: string | null;
  /** Tier elegido para el procesamiento en curso. */
  routedTo: LLMTier | null;
  /** Texto en vivo del STT mientras el usuario habla. */
  sttLive: string;
  /** El último dictado llegó sin texto, o se cortó. Hasta que pase algo nuevo. */
  unheard: boolean;
  /** Subtítulo de Shiro mientras habla (vacío cuando no). */
  subtitle: string;
  /** Historial completo de conversación. */
  history: CompanionMessage[];
  /**
   * El nivel de iniciativa y si se alcanzó el tope de gasto, tal como los
   * anunció el servidor (`initiative:changed`, ADR 0036 §8). `null` hasta el
   * primer anuncio.
   */
  initiative: { level: InitiativeLevel; capReached: boolean } | null;
  /** Apuntes abiertos anunciados por el servidor. `null` hasta el primer anuncio. */
  notes: Note[] | null;
  /**
   * Los sentidos encendidos, con lo último que anunció de cada uno el
   * servidor (`sense:changed`, ADR 0038 §10). El servidor solo anuncia los
   * encendidos, así que vacío es «ninguno» o «todavía no ha dicho nada».
   */
  senses: SenseReport[];
  /**
   * Cómo van los directos, tal como lo anunció el servidor (`live:changed`,
   * ADR 0039 §12). `null` hasta el primer anuncio.
   */
  live: LiveReport | null;
  /**
   * El modo de actividad del dueño y el ámbito de lo que se hable con él,
   * tal como los anunció el servidor (`presence:changed`, ADR 0037 §6).
   * `null` hasta el primer anuncio. `mode` es `null` si el servidor manda
   * un modo que este cliente no conoce: el ámbito, que es lo que protege,
   * se respeta igual.
   */
  activity: { mode: ActivityMode | null; scope: MemoryScope } | null;
  /** De qué ámbito es el historial que se cargó de la memoria. */
  historyScope: MemoryScope;
  /**
   * Este cliente mandó un borrado de memoria y aún no sabe cómo acabó. Si la
   * respuesta se pierde (se cae la conexión), la instantánea que llega al
   * reconectar sustituye al historial en vez de ignorarse.
   */
  memoryClearUnconfirmed: boolean;
}

export const INITIAL_STATE: CompanionState = {
  emotion: 'neutral',
  speaking: false,
  listening: false,
  thinking: false,
  pendingTurnIds: [],
  interruptedTurnIds: [],
  speakingTurnId: null,
  speakingAudioId: null,
  earlyAudioEndId: null,
  routedTo: null,
  sttLive: '',
  unheard: false,
  subtitle: '',
  history: [],
  initiative: null,
  notes: null,
  senses: [],
  live: null,
  activity: null,
  historyScope: 'private',
  memoryClearUnconfirmed: false,
};

export type CompanionAction =
  | { type: 'LISTEN_START' }
  | { type: 'STT_PARTIAL'; text: string }
  | { type: 'STT_FINAL'; text: string; userId: string }
  | { type: 'USER_SAID'; text: string; userId: string; messageId?: string }
  | { type: 'TURN_ACCEPTED'; turnId: string; messageId?: string }
  | { type: 'TURN_ENDED'; turnId: string; outcome: TurnOutcome }
  | { type: 'ROUTED'; tier: LLMTier }
  | {
      type: 'SHIRO_REPLY';
      text: string;
      emotion: Emotion;
      /** Falta si el texto no lo escribió un modelo (un aviso). */
      tier?: LLMTier;
      latencyMs: number;
      turnId?: string;
      origin?: TurnOrigin;
      trigger?: TurnTrigger;
    }
  | { type: 'TURN_MEASURED'; turnId: string; stages: TurnStages; totalMs: number }
  | { type: 'TURN_FAILED'; turnId: string; reason: TurnFailureReason; tier: LLMTier }
  | { type: 'TOOL_REPORTED'; turnId: string; report: ToolReport }
  /** El dueño quiere oír otra vez un mensaje de Shiro. */
  | { type: 'VOICE_REPEATED'; turnId: string; text: string }
  | { type: 'AUDIO_READY'; turnId: string; audioId: string }
  /** Esa voz ya se oye. */
  | { type: 'VOICE_STARTED'; audioId: string }
  /** Con `turnId` y sin audio: ese turno se quedó sin voz. */
  | { type: 'SPEAK_END'; audioId?: string; turnId?: string }
  | { type: 'LISTEN_END' }
  | { type: 'CONNECTION_LOST' }
  | { type: 'VOICE_CUT' }
  | { type: 'SET_EMOTION'; emotion: Emotion }
  | { type: 'INITIATIVE_CHANGED'; level: InitiativeLevel; capReached: boolean }
  | { type: 'NOTES_REPORTED'; notes: Note[] }
  | { type: 'SENSE_CHANGED'; report: SenseReport }
  | { type: 'LIVE_CHANGED'; report: LiveReport }
  | { type: 'ACTIVITY_CHANGED'; mode: ActivityMode | null; scope: MemoryScope }
  /**
   * `scope` falta si lo manda un servidor anterior a los dos almacenes.
   * `pendingTurnIds`: los turnos del dueño que siguen en marcha.
   */
  | {
      type: 'HYDRATE_FROM_MEMORY';
      entries: MemoryEntry[];
      scope?: MemoryScope;
      pendingTurnIds?: string[];
    }
  /** Este cliente mandó la confirmación de un borrado de memoria. */
  | { type: 'MEMORY_CLEAR_SENT' }
  /** El servidor rechazó el borrado sin tocar nada. */
  | { type: 'MEMORY_CLEAR_REJECTED' }
  /** El dueño borró memoria desde `since` (todo, si no viene). */
  | { type: 'MEMORY_CLEARED'; since?: string }
  | { type: 'RESET' };

/**
 * Mapea un `MemoryEntry` (server-side) a un `CompanionMessage` (UI). El
 * cambio sutil: `MemoryEntry.role` es `'user' | 'assistant' | 'tool'` y el
 * chat de la UI usa `'user' | 'shiro'`. Los turnos `tool` no llegan aquí (ver
 * `toHistory`). La metadata rica (emoción, tier, latencia, origen y disparo)
 * viaja en `MemoryEntry.metadata`; aquí la desempacamos.
 */
function entryToMessage(entry: MemoryEntry): CompanionMessage {
  const role: 'user' | 'shiro' = entry.role === 'assistant' ? 'shiro' : 'user';
  const meta = entry.metadata ?? {};
  const message: CompanionMessage = {
    role,
    text: entry.text,
    timestamp: entry.timestamp,
  };
  if (role === 'shiro') {
    if (typeof meta.emotion === 'string') {
      message.emotion = meta.emotion as Emotion;
    }
    if (meta.tier === 'local' || meta.tier === 'cloud') {
      message.tier = meta.tier;
    }
    if (typeof meta.latencyMs === 'number') {
      message.latencyMs = meta.latencyMs;
    }
    if (typeof meta.turnId === 'string') {
      message.turnId = meta.turnId;
    }
    if (meta.origin === 'shiro') {
      message.origin = 'shiro';
      if (isTurnTrigger(meta.trigger)) message.trigger = meta.trigger;
    }
  } else {
    // El servidor guarda el mensaje del dueño con el id de su turno: así un
    // turno que sigue en marcha tras recargar encuentra su mensaje.
    message.turnId = entry.id;
  }
  return message;
}

/**
 * El historial de la memoria. Los turnos `tool` no son mensajes: cada uno
 * cuelga del mensaje del dueño que lo pidió, que es el anterior.
 */
function toHistory(entries: readonly MemoryEntry[]): CompanionMessage[] {
  let history: CompanionMessage[] = [];
  for (const entry of entries) {
    if (entry.role !== 'tool') {
      history.push(entryToMessage(entry));
      continue;
    }
    const report = readToolReport(entry.metadata);
    if (report === undefined) continue;
    history = updateLast(
      history,
      ({ role }) => role === 'user',
      withAction(report, entry.timestamp),
    );
  }
  return history;
}

/** Cambia el último mensaje que cumple algo. Si no hay nada que cambiar, la lista es la misma. */
function updateLast(
  history: CompanionMessage[],
  matches: (message: CompanionMessage) => boolean,
  change: (message: CompanionMessage) => CompanionMessage,
): CompanionMessage[] {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message === undefined || !matches(message)) continue;
    const changed = change(message);
    if (changed === message) return history;
    return [...history.slice(0, index), changed, ...history.slice(index + 1)];
  }
  return history;
}

/** Con la misma lista, el mismo estado: no hay nada que repintar. */
function withHistory(state: CompanionState, history: CompanionMessage[]): CompanionState {
  return history === state.history ? state : { ...state, history };
}

const isAsked =
  (turnId: string) =>
  (message: CompanionMessage): boolean =>
    message.role === 'user' && message.turnId === turnId;

const isReplyTo =
  (turnId: string) =>
  (message: CompanionMessage): boolean =>
    message.role === 'shiro' && message.turnId === turnId;

/** Un turno que falló sin que nadie dijera por qué. */
const UNEXPLAINED: TurnFailure = { reason: 'unknown', tier: 'local' };

const withAction =
  (report: ToolReport, timestamp: string) =>
  (message: CompanionMessage): CompanionMessage => ({
    ...message,
    actions: [...(message.actions ?? []), { ...report, timestamp }],
  });

/**
 * Cómo acabaron los turnos que un corte dejó a medias. Lo que hizo Shiro y lo
 * que contestó salen de la memoria; los fallos, que no se guardan, son los que
 * ya sabía este cliente.
 */
function catchUp(
  history: CompanionMessage[],
  interrupted: readonly string[],
  saved: readonly CompanionMessage[],
  running: readonly string[],
): CompanionMessage[] {
  let caughtUp = history;
  for (const turnId of interrupted) {
    // Pudo llegar en directo, justo antes que la instantánea.
    const reply = caughtUp.some(isReplyTo(turnId)) ? undefined : saved.find(isReplyTo(turnId));
    if (reply !== undefined) caughtUp = [...caughtUp, reply];
    const actions = saved.find(isAsked(turnId))?.actions ?? [];
    const lost = !running.includes(turnId) && !caughtUp.some(isReplyTo(turnId));
    caughtUp = updateLast(caughtUp, isAsked(turnId), (message) => ({
      ...message,
      ...(actions.length > (message.actions?.length ?? 0) && { actions }),
      ...(lost && message.failures === undefined && { failures: [UNEXPLAINED] }),
    }));
  }
  return caughtUp;
}

function endSpeech(state: CompanionState): CompanionState {
  return {
    ...state,
    speaking: false,
    speakingTurnId: null,
    speakingAudioId: null,
    earlyAudioEndId: null,
    subtitle: '',
    thinking: state.pendingTurnIds.length > 0,
  };
}

export function companionReducer(state: CompanionState, action: CompanionAction): CompanionState {
  switch (action.type) {
    case 'LISTEN_START':
      return {
        ...state,
        listening: true,
        sttLive: '',
        unheard: false,
        subtitle: '',
      };

    case 'STT_PARTIAL':
      return { ...state, sttLive: action.text };

    case 'STT_FINAL':
      // Solo transición de estado. El mensaje al historial lo añade
      // `USER_SAID` cuando llegue `user:message` por el bus (lo dispara
      // el cliente al tipear, o el adaptador STT tras una transcripción
      // final). Así el historial recibe input sea tipeado o hablado por
      // un único camino.
      return { ...state, listening: false, sttLive: '', unheard: action.text.trim() === '' };

    case 'USER_SAID':
      return {
        ...state,
        unheard: false,
        history: [
          ...state.history,
          {
            role: 'user',
            text: action.text,
            timestamp: new Date().toISOString(),
            ...(action.messageId !== undefined && { messageId: action.messageId }),
          },
        ],
      };

    case 'TURN_ACCEPTED':
      if (state.pendingTurnIds.includes(action.turnId)) return state;
      return {
        ...state,
        pendingTurnIds: [...state.pendingTurnIds, action.turnId],
        thinking: !state.speaking,
        routedTo: state.pendingTurnIds.length === 0 ? null : state.routedTo,
        history:
          action.messageId === undefined
            ? state.history
            : state.history.map((message) =>
                message.messageId === action.messageId
                  ? { ...message, turnId: action.turnId }
                  : message,
              ),
      };

    case 'TURN_ENDED': {
      if (!state.pendingTurnIds.includes(action.turnId)) return state;
      const pendingTurnIds = state.pendingTurnIds.filter((id) => id !== action.turnId);
      return {
        ...state,
        pendingTurnIds,
        // Falló y nadie dijo por qué: que el mensaje no se quede sin contestar
        // y sin explicación.
        history:
          action.outcome === 'failed'
            ? updateLast(state.history, isAsked(action.turnId), (message) =>
                message.failures === undefined ? { ...message, failures: [UNEXPLAINED] } : message,
              )
            : state.history,
        thinking: !state.speaking && pendingTurnIds.length > 0,
        routedTo: state.pendingTurnIds[0] === action.turnId ? null : state.routedTo,
      };
    }

    case 'ROUTED':
      return { ...state, routedTo: action.tier };

    case 'SHIRO_REPLY':
      return {
        ...state,
        thinking: false,
        unheard: false,
        speaking: true,
        pendingTurnIds: state.pendingTurnIds.filter((id) => id !== action.turnId),
        speakingTurnId: action.turnId ?? null,
        speakingAudioId: null,
        earlyAudioEndId: null,
        routedTo: null,
        emotion: action.emotion,
        subtitle: action.text,
        history: [
          ...state.history,
          {
            role: 'shiro',
            text: action.text,
            emotion: action.emotion,
            ...(action.tier !== undefined && { tier: action.tier }),
            latencyMs: action.latencyMs,
            ...(action.turnId !== undefined && { turnId: action.turnId }),
            ...(action.origin !== undefined ? { origin: action.origin } : {}),
            ...(action.trigger !== undefined ? { trigger: action.trigger } : {}),
            timestamp: new Date().toISOString(),
          },
        ],
      };

    case 'TURN_MEASURED':
      // Los tiempos van a la respuesta de ESE turno, no a la última: con dos
      // turnos solapados la última puede ser de otro, y un cliente que
      // conecta a mitad de turno recibe medidas de respuestas que no vio.
      return withHistory(
        state,
        updateLast(
          state.history,
          ({ role, turnId }) => role === 'shiro' && turnId === action.turnId,
          (reply) => ({ ...reply, voiceReadyMs: action.totalMs, stages: action.stages }),
        ),
      );

    case 'TURN_FAILED': {
      const { reason, tier } = action;
      return withHistory(
        state,
        updateLast(state.history, isAsked(action.turnId), (message) => {
          const failures = message.failures ?? [];
          if (failures.some((known) => known.reason === reason && known.tier === tier)) {
            return message;
          }
          return { ...message, failures: [...failures, { reason, tier }] };
        }),
      );
    }

    case 'TOOL_REPORTED':
      return withHistory(
        state,
        updateLast(
          state.history,
          isAsked(action.turnId),
          withAction(action.report, new Date().toISOString()),
        ),
      );

    case 'VOICE_REPEATED':
      // Como una respuesta, pero sin mensaje nuevo: la voz tarda en llegar.
      return {
        ...state,
        speaking: true,
        speakingTurnId: action.turnId,
        speakingAudioId: null,
        earlyAudioEndId: null,
        subtitle: action.text,
      };

    case 'AUDIO_READY':
      if (action.turnId !== state.speakingTurnId) return state;
      if (action.audioId === state.earlyAudioEndId) return endSpeech(state);
      return { ...state, speakingAudioId: action.audioId, earlyAudioEndId: null };

    case 'VOICE_STARTED':
      if (action.audioId !== state.speakingAudioId) return state;
      // Si era lo que se quedó a medias, ya se está oyendo.
      return withHistory(
        state,
        updateLast(
          state.history,
          ({ role, text }) => role === 'shiro' && text === state.subtitle,
          ({ voiceCut: _cut, ...message }) => message,
        ),
      );

    case 'SPEAK_END':
      if (action.turnId !== undefined && action.turnId !== state.speakingTurnId) return state;
      if (action.audioId !== undefined && action.audioId !== state.speakingAudioId) {
        return state.speaking && state.speakingAudioId === null
          ? { ...state, earlyAudioEndId: action.audioId }
          : state;
      }
      return endSpeech(state);

    case 'LISTEN_END':
      // El micro falló (p. ej. permiso denegado) tras `stt:listening`: sin
      // esto `listening` se quedaba a true para siempre (R-118).
      return { ...state, listening: false, sttLive: '' };

    case 'CONNECTION_LOST':
      // Se cayó el bus: la respuesta en curso ya no llega sola (R-068, R-082).
      // Se apagan los indicadores de turno pero se conserva el historial.
      return {
        ...state,
        thinking: false,
        pendingTurnIds: [],
        interruptedTurnIds: [...state.interruptedTurnIds, ...state.pendingTurnIds],
        speakingTurnId: null,
        speakingAudioId: null,
        earlyAudioEndId: null,
        routedTo: null,
        listening: false,
        speaking: false,
        sttLive: '',
        // Lo que se estaba dictando se pierde: al volver hay que decirlo.
        unheard: state.listening,
        subtitle: '',
        // Lo que saben los sentidos caduca en segundos, y el servidor los
        // anuncia otra vez al conectar: puede haber vuelto con otros.
        senses: [],
        // Igual con el canal del directo: sin servidor no se sabe cómo va.
        live: null,
      };

    case 'VOICE_CUT':
      // Lo emite `AudioProvider` tras cortar un audio al caer la conexión,
      // antes de que `CONNECTION_LOST` borre el subtítulo.
      return withHistory(
        state,
        updateLast(
          state.history,
          ({ role, text }) => role === 'shiro' && text === state.subtitle,
          (message) => ({ ...message, voiceCut: true }),
        ),
      );

    case 'SET_EMOTION':
      return { ...state, emotion: action.emotion };

    case 'INITIATIVE_CHANGED':
      return { ...state, initiative: { level: action.level, capReached: action.capReached } };

    case 'NOTES_REPORTED':
      return { ...state, notes: action.notes };

    case 'SENSE_CHANGED': {
      // Cada anuncio sustituye al anterior del mismo sentido: uno sin datos
      // borra los que hubiera (con un modo público puesto no viajan).
      // Un sentido sigue en la lista hasta que se cae la conexión: se apagan
      // en el archivo, y eso pide reiniciar el servidor. Pasado el tope, los
      // nuevos se ignoran: el evento llega de un bus sin token.
      const { report } = action;
      if (state.senses.some(({ id }) => id === report.id)) {
        return {
          ...state,
          senses: state.senses.map((sense) => (sense.id === report.id ? report : sense)),
        };
      }
      if (state.senses.length >= MAX_SENSES) return state;
      return { ...state, senses: [...state.senses, report] };
    }

    case 'LIVE_CHANGED':
      // Cada anuncio sustituye al anterior.
      return { ...state, live: action.report };

    case 'ACTIVITY_CHANGED': {
      const activity = { mode: action.mode, scope: action.scope };
      if (action.scope !== 'public' || state.activity?.scope === 'public') {
        return { ...state, activity };
      }
      // Al pasar a público, lo privado sale de la vista ya, sin esperar al
      // historial público: ni el chat, ni lo que se estaba diciendo.
      return { ...endSpeech(state), activity, history: [], sttLive: '' };
    }

    case 'HYDRATE_FROM_MEMORY': {
      // El ámbito que anunció el servidor manda: un historial de otro ámbito
      // llegó a destiempo y no se pinta.
      if (
        action.scope !== undefined &&
        state.activity !== null &&
        action.scope !== state.activity.scope
      ) {
        return state;
      }
      // Tras un cambio de ámbito, el historial del nuevo sustituye al que hay.
      const otherScope = action.scope !== undefined && action.scope !== state.historyScope;
      // Si el cliente ya tiene turnos en esta sesión (porque ya se hidrató
      // o porque el usuario habló), de la instantánea solo toma cómo
      // acabaron los que dejó a medias un corte: lo demás se duplicaría.
      // RESET vuelve a habilitar la hidratación.
      //
      // La excepción: se mandó un borrado y su respuesta no llegó (se cayó
      // la conexión). El chat no sabe qué se borró; la instantánea de la
      // reconexión sí, y manda ella.
      const keepsHistory = state.history.length > 0 && !state.memoryClearUnconfirmed && !otherScope;
      const saved = toHistory(action.entries);
      const running = action.pendingTurnIds ?? state.pendingTurnIds;
      const history = keepsHistory
        ? catchUp(state.history, state.interruptedTurnIds, saved, running)
        : saved;
      // Para el servidor un turno acaba con la voz; aquí, con la respuesta.
      const pendingTurnIds = running.filter((turnId) => !history.some(isReplyTo(turnId)));
      return {
        ...state,
        history,
        historyScope: action.scope ?? state.historyScope,
        memoryClearUnconfirmed: false,
        pendingTurnIds,
        interruptedTurnIds: [],
        thinking: !state.speaking && pendingTurnIds.length > 0,
      };
    }

    case 'MEMORY_CLEAR_SENT':
      return { ...state, memoryClearUnconfirmed: true };

    case 'MEMORY_CLEAR_REJECTED':
      return { ...state, memoryClearUnconfirmed: false };

    case 'MEMORY_CLEARED': {
      // El chat pierde lo mismo que la memoria. Solo el historial: lo que
      // Shiro esté diciendo ahora sigue su curso.
      const settled = { ...state, memoryClearUnconfirmed: false };
      if (action.since === undefined) return { ...settled, history: [] };
      const from = Date.parse(action.since);
      // Sin un instante que se pueda leer no se sabe qué quitar: no se quita
      // nada. Lo mismo con un mensaje sin fecha legible: se queda.
      if (Number.isNaN(from)) return settled;
      const stays = ({ timestamp }: { timestamp: string }): boolean => {
        const at = Date.parse(timestamp);
        return Number.isNaN(at) || at < from;
      };
      return {
        ...settled,
        history: state.history
          .filter(stays)
          .map((message) =>
            message.actions === undefined
              ? message
              : { ...message, actions: message.actions.filter(stays) },
          ),
      };
    }

    case 'RESET':
      // El servidor anuncia la iniciativa, los apuntes, los sentidos y el modo
      // al conectar y cuando cambian.
      return {
        ...INITIAL_STATE,
        initiative: state.initiative,
        notes: state.notes,
        senses: state.senses,
        live: state.live,
        activity: state.activity,
      };

    default: {
      // Exhaustive check — si añades una acción nueva al union, TS
      // detecta el switch faltante.
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}
