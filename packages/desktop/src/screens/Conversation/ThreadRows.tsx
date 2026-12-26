/**
 * Lo que no son mensajes: una acción de Shiro, un turno que falló y una voz que
 * se cortó. Los dos últimos se ven también en el escenario si el historial está
 * plegado.
 */

import { StatusMark } from '../../components/Marks';
import type { ToolAction } from '../../state/companion-reducer';
import { clockTime } from './thread-time';
import { VOICE_CUT, type FailureItem, type VoiceCutItem } from './thread-view';
import { describeAction } from './tool-action-text';
import styles from './ThreadRows.module.css';

/** Lo que se puede hacer desde el hilo. */
export interface ThreadActions {
  repeat: (text: string) => void;
  /** Por qué ahora no puede repetirlo en voz. Si falta, puede. */
  repeatBlocked?: string | undefined;
  /** Vuelve a mandar un mensaje. Falta si ahora no se puede. */
  retry?: ((text: string) => void) | undefined;
  /** Lleva a donde se ponen las claves. */
  checkKey?: (() => void) | undefined;
}

export function Time({ timestamp }: { timestamp: string }): JSX.Element | null {
  const time = clockTime(timestamp);
  if (time === undefined) return null;
  return (
    <time className={styles.time} dateTime={timestamp}>
      {time}
    </time>
  );
}

export function RepeatButton({
  text,
  actions,
}: {
  text: string;
  actions: ThreadActions;
}): JSX.Element {
  return (
    <button
      type="button"
      className={styles.button}
      disabled={actions.repeatBlocked !== undefined}
      title={actions.repeatBlocked}
      onClick={() => {
        actions.repeat(text);
      }}
    >
      Repetir en voz
    </button>
  );
}

export function ActionRow({ action }: { action: ToolAction }): JSX.Element {
  const { verb, subject, note } = describeAction(action);
  return (
    <div className={styles.action}>
      <StatusMark state={action.ok ? 'ok' : 'down'} />
      <p className={styles.text}>
        {verb}
        {subject !== undefined && (
          <>
            {' '}
            <code>{subject}</code>
          </>
        )}
        {note !== undefined && <span className={styles.note}> · {note}</span>}
      </p>
      <Time timestamp={action.timestamp} />
    </div>
  );
}

export function FailureRow({
  item: { failure, retry },
  actions,
}: {
  item: FailureItem;
  actions: ThreadActions;
}): JSX.Element {
  const { outcome, title, causes, checkKey } = failure;
  return (
    <div className={outcome === 'lost' ? `${styles.row} ${styles.lost}` : styles.row}>
      <p className={styles.title}>
        <StatusMark state={outcome === 'lost' ? 'down' : 'partial'} />
        {title}
      </p>
      {causes.map((cause) => (
        <p key={cause} className={styles.text}>
          {cause}
        </p>
      ))}
      <div className={styles.buttons}>
        {checkKey && actions.checkKey !== undefined && (
          <button type="button" className={styles.button} onClick={actions.checkKey}>
            Revisar la clave
          </button>
        )}
        {retry !== undefined && (
          <button
            type="button"
            className={styles.button}
            disabled={actions.retry === undefined}
            onClick={() => {
              actions.retry?.(retry);
            }}
          >
            Reintentar
          </button>
        )}
      </div>
      {retry !== undefined && (
        <p className={styles.note}>Tu mensaje no se ha perdido. Lo reenvío si reintentas.</p>
      )}
    </div>
  );
}

export function VoiceCutRow({
  item,
  actions,
}: {
  item: VoiceCutItem;
  actions: ThreadActions;
}): JSX.Element {
  return (
    <div className={styles.row}>
      <p className={styles.title}>
        <StatusMark state="partial" />
        {VOICE_CUT.title}
      </p>
      <p className={styles.text}>{VOICE_CUT.cause} El texto sí está entero.</p>
      <div className={styles.buttons}>
        <RepeatButton text={item.text} actions={actions} />
      </div>
    </div>
  );
}
