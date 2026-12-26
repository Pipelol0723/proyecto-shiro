/**
 * useCompanionState — hook que conecta el `companionReducer` al
 * EventBus. Devuelve `[state, dispatch]` para que componentes
 * inspeccionen el state y disparen acciones puntuales (e.g. RESET).
 *
 * Eventos suscritos (mapeo state ↔ EventBus, ver
 * `docs/architecture.md`):
 *
 *   stt:listening    → LISTEN_START
 *   stt:partial      → STT_PARTIAL
 *   stt:transcribed  → STT_FINAL (apaga listening, limpia sttLive)
 *                      + re-emite `user:message` con el texto final,
 *                        para que un turno hablado entre al pipeline
 *                        conversacional por el MISMO camino que un
 *                        turno tipeado. Ver "Por qué…" abajo.
 *   user:message     → USER_SAID (añade el mensaje del usuario al historial)
 *   turn:accepted    → TURN_ACCEPTED (solo turnos del dueño)
 *   turn:ended       → TURN_ENDED
 *   llm:failed       → TURN_FAILED (en el mensaje del dueño de ese turno)
 *   tool:reported    → TOOL_REPORTED (igual: lo que Shiro hizo para contestarlo)
 *   tts:repeat       → VOICE_REPEATED (lo emite este cliente: quiere oírlo otra vez)
 *   router:routed    → ROUTED
 *   llm:responded    → SHIRO_REPLY (con el origen y el disparo conocido)
 *   initiative:changed → INITIATIVE_CHANGED (nivel y tope del servidor)
 *   notes:reported   → NOTES_REPORTED (apuntes abiertos del servidor)
 *   sense:changed    → SENSE_CHANGED (estado y datos de un sentido encendido)
 *   live:changed     → LIVE_CHANGED (cómo van los directos: la faceta y el canal del chat)
 *   presence:changed → ACTIVITY_CHANGED (modo de actividad y ámbito del servidor)
 *   tts:audio-started → VOICE_STARTED (si repetía una voz cortada, ya se oye)
 *   tts:audio-ended  → SPEAK_END
 *   memory:snapshot  → HYDRATE_FROM_MEMORY (rehidrata el chat al reconectar y al
 *                      cambiar de ámbito, y dice cómo acabó lo que un corte
 *                      dejó a medias)
 *   memory:cleared   → MEMORY_CLEARED (el dueño borró memoria: el chat pierde lo mismo)
 *   memory:clear     → MEMORY_CLEAR_SENT (lo emite este cliente al confirmar; si la
 *                      respuesta se pierde, la instantánea de la reconexión manda)
 *   memory:clear-rejected → MEMORY_CLEAR_REJECTED (salvo `failed`, que pudo borrar algo)
 *
 * Por qué `user:message` añade al historial y no `stt:transcribed`:
 *
 * El cliente emite `user:message` tanto cuando el usuario tipea (input
 * de texto) como cuando STT entrega una transcripción final (PTT real
 * del micro). Unificar el historial sobre ese evento mantiene el
 * código DRY y, más importante, hace que el flujo conversacional
 * server-side (router → LLM → memoria → tts) sea idéntico para texto
 * y voz — el server no distingue.
 *
 * Texto vacío del STT: si Whisper devuelve `""` (silencio puro, ruido,
 * VAD que cortó todo) NO emitimos `user:message`. Evita disparar un
 * turno sin contenido.
 *
 * Race condition multi-cliente: si dos clientes del mismo bus están
 * conectados y ambos suscriben este hook, ambos emitirían
 * `user:message` al recibir el mismo `stt:transcribed` broadcasted.
 * En V1 el desktop es el único origen de STT, así que el riesgo es
 * teórico — el día que múltiples clientes hablen habrá que añadir un
 * `origin` al payload del STT y filtrar aquí.
 *
 * `llm:chunk` no se consume aquí — lo procesará el TTS cuando llegue.
 */

import { useReducer } from 'react';
import {
  isActivityMode,
  isInitiativeLevel,
  isMemoryScope,
  isTurnFailureReason,
  isTurnTrigger,
} from '@proyecto-shiro/core';
import { useBus, useBusEvent } from '../use-bus';
import {
  companionReducer,
  INITIAL_STATE,
  type CompanionAction,
  type CompanionState,
} from './companion-reducer';
import { newMessageId } from './message-id';
import { readOpenNotes } from './open-notes';
import { readLiveReport } from './live-report';
import { readSenseReport } from './sense-report';
import { readToolReport } from './tool-action';

export function useCompanionState(): [CompanionState, React.Dispatch<CompanionAction>] {
  const bus = useBus();
  const [state, dispatch] = useReducer(companionReducer, INITIAL_STATE);

  useBusEvent('stt:listening', () => {
    dispatch({ type: 'LISTEN_START' });
  });

  useBusEvent('stt:partial', (p) => {
    dispatch({ type: 'STT_PARTIAL', text: p.text });
  });

  useBusEvent('stt:transcribed', (p) => {
    dispatch({ type: 'STT_FINAL', text: p.text, userId: p.userId });
    // Solo turnos con contenido real. Whisper devuelve "" en silencios
    // puros o cuando el VAD recorta todo — no queremos invocar al LLM
    // por un PTT en blanco.
    const trimmed = p.text.trim();
    if (trimmed.length > 0) {
      void bus.emit('user:message', {
        text: trimmed,
        userId: p.userId,
        messageId: newMessageId(),
      });
    }
  });

  useBusEvent('user:message', (p) => {
    dispatch({ ...p, type: 'USER_SAID' });
  });

  useBusEvent('turn:accepted', (p) => {
    if (p.origin === 'user') dispatch({ ...p, type: 'TURN_ACCEPTED' });
  });

  useBusEvent('turn:ended', (p) => {
    if (p.origin === 'user') {
      dispatch({ type: 'TURN_ENDED', turnId: p.turnId, outcome: p.outcome });
    }
  });

  useBusEvent('router:routed', (p) => {
    dispatch({ type: 'ROUTED', tier: p.tier });
  });

  useBusEvent('llm:responded', (p) => {
    dispatch({
      type: 'SHIRO_REPLY',
      text: p.text,
      emotion: p.emotion,
      // Un aviso del sistema no trae `tier`.
      ...(p.tier !== undefined && { tier: p.tier }),
      latencyMs: p.latencyMs,
      turnId: p.turnId,
      origin: p.origin,
      ...(isTurnTrigger(p.trigger) ? { trigger: p.trigger } : {}),
    });
  });

  useBusEvent('initiative:changed', (p) => {
    // Llega de fuera: un servidor más nuevo puede mandar un nivel que este
    // cliente no conoce. Entonces se queda con lo último que entendió.
    const level: unknown = p.level;
    const capReached: unknown = p.capReached;
    if (!isInitiativeLevel(level) || typeof capReached !== 'boolean') return;
    dispatch({ type: 'INITIATIVE_CHANGED', level, capReached });
  });

  useBusEvent('notes:reported', (p) => {
    const notes = readOpenNotes(p.notes);
    if (notes !== undefined) dispatch({ type: 'NOTES_REPORTED', notes });
  });

  useBusEvent('sense:changed', (p) => {
    // Llega de un bus sin token: se comprueba antes de guardarlo.
    const report = readSenseReport(p);
    if (report !== undefined) dispatch({ type: 'SENSE_CHANGED', report });
  });

  useBusEvent('live:changed', (p) => {
    // Llega de un bus sin token: se comprueba antes de guardarlo.
    const report = readLiveReport(p);
    if (report !== undefined) dispatch({ type: 'LIVE_CHANGED', report });
  });

  useBusEvent('presence:changed', (p) => {
    // Llega de fuera. Sin un ámbito que se entienda no se sabe qué enseñar:
    // se queda con lo último. Un modo desconocido (un servidor más nuevo) no
    // quita que el ámbito se respete.
    const mode: unknown = p.activity;
    const scope: unknown = p.scope;
    if (!isMemoryScope(scope)) return;
    dispatch({ type: 'ACTIVITY_CHANGED', mode: isActivityMode(mode) ? mode : null, scope });
  });

  useBusEvent('turn:measured', (p) => {
    dispatch({ type: 'TURN_MEASURED', turnId: p.turnId, stages: p.stages, totalMs: p.totalMs });
  });

  useBusEvent('llm:failed', (p) => {
    // El motivo viene del servidor; si no es de la lista cerrada (un servidor
    // más nuevo, o un frame raro), se muestra el aviso genérico.
    const reason = isTurnFailureReason(p.reason) ? p.reason : 'unknown';
    const tier = p.tier === 'cloud' ? 'cloud' : 'local';
    dispatch({ type: 'TURN_FAILED', turnId: p.turnId, reason, tier });
  });

  useBusEvent('tool:reported', (p) => {
    // Llega de un bus sin token: se comprueba antes de guardarlo.
    const report = readToolReport(p);
    if (report !== undefined) dispatch({ type: 'TOOL_REPORTED', turnId: p.turnId, report });
  });

  useBusEvent('tts:repeat', (p) => {
    dispatch({ type: 'VOICE_REPEATED', turnId: p.turnId, text: p.text });
  });

  useBusEvent('tts:audio', (p) => {
    dispatch({ type: 'AUDIO_READY', turnId: p.turnId, audioId: p.audioId });
  });

  useBusEvent('tts:audio-started', (p) => {
    dispatch({ type: 'VOICE_STARTED', audioId: p.audioId });
  });

  useBusEvent('tts:audio-ended', (p) => {
    dispatch({ ...p, type: 'SPEAK_END' });
  });

  useBusEvent('memory:snapshot', (p) => {
    const scope: unknown = p.scope;
    const pending: unknown = p.pendingTurnIds;
    dispatch({
      type: 'HYDRATE_FROM_MEMORY',
      entries: p.entries,
      ...(isMemoryScope(scope) ? { scope } : {}),
      ...(Array.isArray(pending)
        ? { pendingTurnIds: pending.filter((id): id is string => typeof id === 'string') }
        : {}),
    });
  });

  useBusEvent('memory:cleared', (p) => {
    dispatch({ type: 'MEMORY_CLEARED', ...(p.since === undefined ? {} : { since: p.since }) });
  });

  // La confirmación del borrado la emite la sección Memoria de este cliente.
  useBusEvent('memory:clear', () => {
    dispatch({ type: 'MEMORY_CLEAR_SENT' });
  });

  useBusEvent('memory:clear-rejected', (p) => {
    // `failed` pudo borrar una parte: se sigue sin saber qué queda.
    if (p.reason !== 'failed') dispatch({ type: 'MEMORY_CLEAR_REJECTED' });
  });

  return [state, dispatch];
}
