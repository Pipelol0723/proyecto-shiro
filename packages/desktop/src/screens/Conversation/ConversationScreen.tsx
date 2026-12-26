/**
 * ConversationScreen — el escenario y, a su lado, el historial.
 *
 * El escenario enseña a Shiro, su estado en una línea, lo que se dice y el
 * campo para escribirle o hablarle. Qué estado toca lo decide `stage-view.ts`:
 * uno solo cada vez, y los problemas (sin oído, sin conexión) dentro del
 * escenario, sin tapar nada.
 *
 * Toda la lógica del turno (router/llm/tts) vive server-side desde ADR 0012:
 * aquí solo se emite `user:message`, se captura el micro (que habla con el
 * microservicio Whisper) y se consumen los eventos que el servidor devuelve.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Avatar } from '../../components/Avatar';
import { useBus } from '../../use-bus';
import { useConnectionState } from '../../connection/use-connection';
import type { WakeUp } from '../../health/use-wake-up';
import { readFlag, writeFlag } from '../../layout/stored-flag';
import { newMessageId } from '../../state/message-id';
import { LOCAL_USER_ID } from '../../state/local-user';
import { useCompanion } from '../../state/use-companion';
import { useMicrophonePTT } from '../../audio/useMicrophonePTT';
import { useAudio } from '../../audio/use-audio';
import { ChatPanel } from './ChatPanel';
import { CircuitLine } from './CircuitLine';
import { Composer } from './Composer';
import type { DockNotice } from './dock-notices';
import { draftScope, isDrafting, NO_DRAFTS, type Drafts } from './drafts';
import { Notice } from './Notice';
import { StageWords } from './StageWords';
import { FailureRow, VoiceCutRow, type ThreadActions } from './ThreadRows';
import { stageView } from './stage-view';
import { announceTail, threadTail } from './thread-view';
import { useNarrowWindow } from './use-narrow-window';
import styles from './ConversationScreen.module.css';

const DEFAULT_AVATAR_SIZE = 560;
const MIN_AVATAR_SIZE = 180;
const MAX_AVATAR_SIZE = 720;
/** Lo que ocupan el texto, el campo y los atajos bajo Shiro. */
const BELOW_AVATAR_PX = 300;

/** Sin quien lo cuente (las pruebas que montan solo la pantalla), ya arrancó. */
const AWAKE: WakeUp = { phase: 'awake', health: null };

function clampAvatarSize(size: number): number {
  return Math.min(MAX_AVATAR_SIZE, Math.max(MIN_AVATAR_SIZE, Math.floor(size)));
}

export interface ConversationScreenProps {
  onComposingChange?: (value: boolean) => void;
  /** Cómo va el arranque y qué servicios responden. */
  wakeUp?: WakeUp;
  /** Lleva a Sistema, donde se ve qué está apagado. */
  onOpenSystem?: () => void;
  /** Lleva a donde se ponen las claves. */
  onCheckKey?: () => void;
  /** Dónde se guarda lo que hay a medio escribir mientras se mira otra pantalla. */
  savedDrafts?: MutableRefObject<Drafts>;
  /** Los avisos que van al pie del historial. */
  notices?: readonly DockNotice[] | undefined;
}

export function ConversationScreen({
  onComposingChange,
  wakeUp = AWAKE,
  onOpenSystem,
  onCheckKey,
  savedDrafts,
  notices,
}: ConversationScreenProps = {}): JSX.Element {
  const bus = useBus();
  const [state, dispatch] = useCompanion();
  // Sin conexión abierta no se puede escribir ni hablar (P-07a, R-068).
  const connected = useConnectionState() === 'open';
  // Con un modo público puesto, lo que se escribía en privado se guarda: ni se
  // ve ni se manda. Vuelve con el modo.
  const scope = draftScope(state);
  const [drafts, setDrafts] = useState(savedDrafts?.current ?? NO_DRAFTS);
  const draft = drafts[scope];
  const setDraft = (text: string): void => {
    setDrafts((all) => ({ ...all, [scope]: text }));
  };
  const lastDrafts = useRef(drafts);
  lastDrafts.current = drafts;
  // En una ventana estrecha el historial empieza plegado; cada ancho recuerda
  // lo suyo.
  const width = useNarrowWindow() ? 'narrow' : 'wide';
  const [chatsOpen, setChatsOpen] = useState(() => ({
    wide: readFlag('chat-open:wide', true),
    narrow: readFlag('chat-open:narrow', false),
  }));
  const chatOpen = chatsOpen[width];
  const toggleChat = useCallback((): void => {
    writeFlag(`chat-open:${width}`, !chatOpen);
    setChatsOpen((open) => ({ ...open, [width]: !chatOpen }));
  }, [width, chatOpen]);
  const stageRef = useRef<HTMLElement | null>(null);
  const figureRef = useRef<HTMLDivElement | null>(null);
  const meterRef = useRef<HTMLSpanElement | null>(null);
  const [avatarSize, setAvatarSize] = useState(DEFAULT_AVATAR_SIZE);

  // Un mensaje a medias, escrito o dictándose: lo lleva el informe de
  // presencia (ADR 0036, §4) como un sí o un no. Al salir de la pantalla el
  // borrador se guarda y lo cuenta `AwayDraft`; el dictado se corta.
  const composing = isDrafting(drafts, scope) || state.listening;
  useEffect(() => {
    onComposingChange?.(composing);
  }, [composing, onComposingChange]);
  useEffect(() => {
    return () => {
      if (savedDrafts !== undefined) savedDrafts.current = lastDrafts.current;
    };
  }, [savedDrafts]);
  useEffect(() => {
    return () => {
      // Al salir se desmonta el micro y su dictado se corta sin transcripción:
      // sin esto, «Te escucho» seguía puesto al volver.
      dispatch({ type: 'LISTEN_END' });
    };
  }, [dispatch]);

  // El tamaño sale del escenario y no del hueco que deja el texto: cambiarlo
  // reconstruye el modelo Live2D. Si el hueco se queda corto (un aviso, una
  // frase larga), la figura solo se encoge.
  useEffect(() => {
    const stage = stageRef.current;
    const figure = figureRef.current;
    if (stage === null || figure === null) return;

    const update = (): void => {
      const { width, height } = stage.getBoundingClientRect();
      const size = clampAvatarSize(Math.min(width * 0.56, height - BELOW_AVATAR_PX));
      setAvatarSize(size);
      const fit = figure.clientHeight === 0 ? 1 : Math.min(1, figure.clientHeight / size);
      figure.style.setProperty('--fit', fit.toFixed(3));
    };

    update();
    const resizeObserver = new ResizeObserver(update);
    resizeObserver.observe(stage);
    resizeObserver.observe(figure);

    return () => {
      resizeObserver.disconnect();
    };
  }, []);

  // El audio TTS lo reproduce `AudioProvider` (global, sobrevive al cambio
  // de pantalla). Mute persistido en localStorage por cliente (ver ADR
  // 0020) — el toggle de la UI cambia esta preferencia.
  const ttsPlayback = useAudio();

  // Mientras piensa se puede ir escribiendo, pero no enviar. Mientras habla sí,
  // y antes se corta su voz (ADR 0020, decisión 4): si no, habría que esperar
  // a que acabara una frase que ya no viene a cuento.
  const { thinking, speaking, speakingTurnId } = state;
  const { cancel: cancelVoice } = ttsPlayback;
  const stopSpeaking = useCallback((): void => {
    cancelVoice(speakingTurnId);
    if (speaking) dispatch({ type: 'SPEAK_END' });
  }, [cancelVoice, speakingTurnId, speaking, dispatch]);
  const beginInput = useCallback((): boolean => {
    if (!connected || thinking) return false;
    stopSpeaking();
    return true;
  }, [connected, thinking, stopSpeaking]);
  useEffect(() => {
    if (!speaking) return;
    function onKeyDown(e: KeyboardEvent): void {
      // Con un permiso por contestar, Escape es suyo. Se mira en la captura,
      // antes de que el diálogo se cierre con esa misma pulsación.
      // Y `isComposing`: ese Escape cierra las sugerencias de un teclado asiático.
      if (e.key !== 'Escape' || e.isComposing) return;
      if (document.querySelector('[role="alertdialog"]') !== null) return;
      stopSpeaking();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [speaking, stopSpeaking]);

  // Cuatro veces por segundo: va directo al nodo, sin repintar la pantalla.
  const showLevel = useCallback((level: number): void => {
    meterRef.current?.style.setProperty('--mic-level', level.toFixed(2));
  }, []);
  const ptt = useMicrophonePTT({
    bus,
    userId: LOCAL_USER_ID,
    // Un turno aceptado durante la captura aún debe dejar pasar el keyup.
    enabled: connected,
    beforeStart: beginInput,
    onLevel: showLevel,
  });
  const micActive = ptt.state === 'recording' || ptt.state === 'requesting';
  const finishing = ptt.state === 'finalizing';
  const micDisabled =
    ptt.state === 'unsupported' || finishing || (thinking && !micActive) || !connected;

  // Si se pierde la conexión con un dictado en curso, `enabled` desmonta los
  // listeners de teclado (se pierde el keyup) y el botón queda deshabilitado
  // (se pierde el pointerup): hay que cortarlo aquí. También si el micro aún
  // arrancaba, porque empezaría a grabar sin nadie que lo suelte, y si ya se
  // estaba transcribiendo, porque el texto entraría en el historial sin que el
  // servidor lo recibiera. Que se perdió lo dice `CONNECTION_LOST`.
  const { cancel: pttCancel, dismissError } = ptt;
  const dictating = micActive || finishing;
  useEffect(() => {
    if (!connected && dictating) pttCancel();
  }, [connected, dictating, pttCancel]);

  // Si el micro falla tras `stt:listening` (permiso denegado, sin dispositivo),
  // nadie emitiría `stt:transcribed` y «Te escucho» quedaría fijo (R-118).
  useEffect(() => {
    if (ptt.state === 'error' && state.listening) dispatch({ type: 'LISTEN_END' });
  }, [ptt.state, state.listening, dispatch]);

  // Si el fallo es de Whisper, el informe de salud que se tiene ya no vale.
  const whisperFailed = ptt.state === 'error' && ptt.whisperFailed;
  useEffect(() => {
    if (whisperFailed) void bus.emit('system:health-check', {});
  }, [bus, whisperFailed]);

  const sendMessage = useCallback(
    (text: string): boolean => {
      if (text.trim() === '' || !beginInput()) return false;
      void bus.emit('user:message', {
        text: text.trim(),
        userId: LOCAL_USER_ID,
        messageId: newMessageId(),
      });
      return true;
    },
    [bus, beginInput],
  );

  const { muted } = ttsPlayback;
  const repeatBlocked = (() => {
    if (muted) return 'Estoy silenciada en este dispositivo.';
    if (!connected) return 'Sin conexión no puedo.';
    if (state.listening || dictating) return 'Te estoy escuchando.';
    if (thinking) return 'Estoy pensando: espera un momento.';
    return speaking ? 'Ya estoy hablando.' : undefined;
  })();
  const canSend = connected && !thinking;
  const actions = useMemo<ThreadActions>(
    () => ({
      repeat: (text) => {
        void bus.emit('tts:repeat', { turnId: newMessageId(), text, userId: LOCAL_USER_ID });
      },
      repeatBlocked,
      retry: canSend ? sendMessage : undefined,
      checkKey: onCheckKey,
    }),
    [bus, repeatBlocked, canSend, sendMessage, onCheckKey],
  );

  const view = stageView({
    connected,
    wakeUp,
    listening: state.listening,
    finishing,
    speaking,
    thinking,
    unheard: state.unheard,
    hasHistory: state.history.length > 0,
  });
  const { history, pendingTurnIds, interruptedTurnIds, subtitle } = state;
  // De un turno que un corte dejó a medias tampoco se sabe aún cómo acaba.
  const unsettled = useMemo(
    () => [...pendingTurnIds, ...interruptedTurnIds],
    [pendingTurnIds, interruptedTurnIds],
  );
  const lastMessage = history.at(-1);
  // Lo último que salió mal, hasta que se empieza otro turno. No depende del día.
  const tail = threadTail({ history, pendingTurnIds: unsettled, subtitle, today: '' });
  // Mientras se dicta, bajo Shiro va lo que va entendiendo.
  const shownTail = chatOpen || state.listening ? undefined : tail;

  // Whisper ha vuelto: el aviso de que no contestaba ya no es verdad. Solo si
  // consta que estuvo caído; otros fallos suyos no se arreglan así.
  const wasDeaf = useRef(false);
  useEffect(() => {
    if (wasDeaf.current && !view.deaf && whisperFailed) dismissError();
    wasDeaf.current = view.deaf;
  }, [view.deaf, whisperFailed, dismissError]);

  const micTitle = (() => {
    if (ptt.state === 'unsupported') return 'Aquí no puedo usar el micrófono';
    if (!connected) return 'Micrófono no disponible sin conexión';
    if (micActive) return 'Te escucho: suelta para enviar';
    if (finishing) return 'Estoy pasando a texto lo que has dicho';
    if (thinking) return 'Estoy pensando: espera un momento para hablar';
    if (view.deaf) return 'Whisper está apagado: mantén pulsado para probar otra vez';
    if (speaking) return 'Interrumpirme y hablar';
    return 'Mantén pulsado para hablar';
  })();
  const openSystem =
    onOpenSystem === undefined ? undefined : { label: 'Abrir Sistema', onClick: onOpenSystem };

  return (
    <div className={styles.screen}>
      <section ref={stageRef} className={styles.stage} aria-label="Escenario">
        <div ref={figureRef} className={styles.figure}>
          <CircuitLine />
          <div className={styles.avatar}>
            <Avatar
              emotion={state.emotion}
              speaking={speaking}
              listening={state.listening}
              thinking={thinking}
              presence={view.presence}
              size={avatarSize}
              audioElement={ttsPlayback.audioElement}
            />
          </div>
          <CircuitLine flipped />
        </div>

        <StageWords
          view={view}
          heard={state.sttLive}
          finishing={finishing}
          question={lastMessage?.role === 'user' ? lastMessage.text : undefined}
          subtitle={subtitle}
          reply={lastMessage?.role === 'shiro' ? lastMessage : undefined}
          chatOpen={chatOpen}
          muted={muted}
          connected={connected}
          meterRef={meterRef}
        />

        {/* Con el historial abierto esto se ve en el hilo; aquí, si está plegado.
            A un lector de pantalla se lo dice siempre este sitio. */}
        <div className={styles.announcer} aria-live="polite" aria-atomic="true" data-announcer>
          {tail !== undefined && announceTail(tail)}
        </div>
        <div className={styles.notices}>
          {shownTail?.kind === 'failure' && <FailureRow item={shownTail} actions={actions} />}
          {shownTail?.kind === 'voice-cut' && <VoiceCutRow item={shownTail} actions={actions} />}
          {ptt.state === 'error' && ptt.error !== null ? (
            <Notice role="alert" action={ptt.whisperFailed ? openSystem : undefined}>
              {ptt.error}
            </Notice>
          ) : (
            view.deaf &&
            view.state === 'idle' && (
              <>
                <Notice action={openSystem}>No te oigo. Whisper está apagado.</Notice>
                <p className={styles.aside}>Escribir sigue funcionando.</p>
              </>
            )
          )}
        </div>

        <Composer
          draft={draft}
          onDraftChange={setDraft}
          onSend={() => {
            if (sendMessage(draft)) setDraft('');
          }}
          onStop={stopSpeaking}
          placeholder={view.placeholder}
          connected={connected}
          thinking={thinking}
          speaking={speaking}
          mic={{
            active: micActive,
            disabled: micDisabled,
            deaf: view.deaf,
            title: micTitle,
            onPress: () => {
              void ptt.start();
            },
            onRelease: () => {
              if (micActive) void ptt.stop();
            },
          }}
          muted={muted}
          onMutedChange={ttsPlayback.setMuted}
        />
      </section>

      {/* Otro historial es otro panel: se abre por el final y sin nada a medias. */}
      <ChatPanel
        key={state.historyScope}
        history={history}
        pendingTurnIds={unsettled}
        subtitle={subtitle}
        open={chatOpen}
        onToggle={toggleChat}
        actions={actions}
        notices={notices}
      />
    </div>
  );
}
