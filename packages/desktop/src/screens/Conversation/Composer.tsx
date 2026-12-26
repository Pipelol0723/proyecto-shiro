/**
 * El campo de la conversación: micro, texto y un botón que envía o, mientras
 * Shiro habla y no hay nada escrito, la detiene. Debajo, los atajos.
 */

import { IconMic, IconSend, IconStop } from '../../components/Icons';
import styles from './ConversationScreen.module.css';

export interface ComposerProps {
  draft: string;
  onDraftChange: (draft: string) => void;
  onSend: () => void;
  onStop: () => void;
  placeholder: string;
  connected: boolean;
  thinking: boolean;
  speaking: boolean;
  mic: {
    active: boolean;
    disabled: boolean;
    /** Whisper está apagado: se puede pulsar para probar, pero avisa antes. */
    deaf: boolean;
    title: string;
    onPress: () => void;
    onRelease: () => void;
  };
  muted: boolean;
  onMutedChange: (muted: boolean) => void;
}

export function Composer(props: ComposerProps): JSX.Element {
  const { draft, connected, thinking, speaking, mic, muted } = props;
  const empty = draft.trim() === '';
  const stops = speaking && empty;

  return (
    <>
      <form
        className={styles.inputDock}
        onSubmit={(e) => {
          e.preventDefault();
          if (stops) props.onStop();
          else props.onSend();
        }}
      >
        {/* Mantener pulsado captura y soltar envía, igual que con Espacio. Con el
            puntero capturado, soltarlo llega aquí aunque se haya salido del botón. */}
        <button
          type="button"
          className={styles.mic}
          data-ptt
          data-deaf={mic.deaf}
          disabled={mic.disabled}
          onPointerDown={(e) => {
            if (mic.disabled) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            mic.onPress();
          }}
          onPointerUp={mic.onRelease}
          onPointerCancel={mic.onRelease}
          title={mic.title}
          aria-label={mic.title}
          aria-pressed={mic.active}
        >
          <IconMic crossed={mic.deaf} />
        </button>
        <textarea
          className={styles.input}
          rows={1}
          aria-label="Mensaje para Shiro"
          placeholder={props.placeholder}
          value={draft}
          disabled={!connected}
          onChange={(e) => {
            props.onDraftChange(e.currentTarget.value);
          }}
          onKeyDown={(e) => {
            // `isComposing`: ese Intro acepta una palabra a medio componer.
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            props.onSend();
          }}
        />
        <button
          type="submit"
          className={stops ? styles.stop : styles.send}
          disabled={!stops && (thinking || !connected || empty)}
          aria-label={stops ? 'Detener' : 'Enviar'}
        >
          {stops ? <IconStop /> : <IconSend />}
          {stops && 'Detener'}
        </button>
      </form>

      <div className={styles.hints}>
        <span>
          <kbd>Espacio</kbd> hablar
        </span>
        <span>
          <kbd>Intro</kbd> enviar
        </span>
        <span>
          <kbd>Esc</kbd> detener
        </span>
        {/* Hasta que la voz tenga su sitio en Shiro (RD-8). */}
        <button
          type="button"
          className={styles.voice}
          onClick={() => {
            props.onMutedChange(!muted);
          }}
          title={muted ? 'Volver a oírme en este dispositivo' : 'Silenciarme en este dispositivo'}
        >
          {muted ? 'Voz silenciada' : 'Voz activada'}
        </button>
      </div>
    </>
  );
}
