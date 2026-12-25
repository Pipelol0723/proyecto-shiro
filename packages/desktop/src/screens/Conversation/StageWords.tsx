/**
 * Lo que se lee bajo Shiro: el estado en una línea y, según cuál sea, su
 * frase, lo que va entendiendo, lo que le preguntaste o su subtítulo.
 */

import { useEffect, useState, type Ref } from 'react';
import { BusyMark, StatusMark } from '../../components/Marks';
import type { CompanionMessage } from '../../state/companion-reducer';
import type { StageView } from './stage-view';
import styles from './StageWords.module.css';

const METER_BARS = [0, 1, 2, 3, 4, 5, 6, 7];

export interface StageWordsProps {
  view: StageView;
  /** Lo que Whisper va entendiendo mientras se dicta. */
  heard: string;
  /** Ya se soltó el micro y falta la transcripción. */
  finishing: boolean;
  /** El último mensaje, si es del dueño: a lo que Shiro le da vueltas. */
  question: string | undefined;
  subtitle: string;
  /** El último mensaje, si es de Shiro. */
  reply: CompanionMessage | undefined;
  /** El historial está a la vista: en reposo no hace falta repetirla aquí. */
  chatOpen: boolean;
  /** No se la oye: su respuesta se le da también al lector de pantalla. */
  muted: boolean;
  connected: boolean;
  /** Recibe el nivel de la voz en `--mic-level`, de 0 a 1. */
  meterRef: Ref<HTMLSpanElement>;
}

export function StageWords(props: StageWordsProps): JSX.Element {
  const { view, heard, finishing, question, subtitle, reply, chatOpen, muted } = props;
  const { connected, meterRef } = props;
  const { state, name, note } = view;
  const lastWords = state === 'idle' && note === undefined && !chatOpen ? reply?.text : undefined;
  const caption = state === 'speaking' ? subtitle : lastWords;

  // Qué respuesta no se oyó, para leérsela al lector de pantalla. Se apunta al
  // llegar, aunque el micro esté pulsado, y por su hora: la última del historial
  // puede ser otra al cambiar de ámbito.
  const repliedAt = reply?.timestamp;
  const [unspoken, setUnspoken] = useState<string>();
  useEffect(() => {
    if (subtitle !== '') setUnspoken(muted ? repliedAt : undefined);
  }, [subtitle, muted, repliedAt]);

  return (
    <div className={styles.words}>
      <div className={styles.status} role="status">
        <p className={styles.state}>
          {state === 'listening' && !finishing && (
            <span ref={meterRef} className={styles.meter} data-meter aria-hidden="true">
              {METER_BARS.map((bar) => (
                <i key={bar} style={{ '--bar': bar } as React.CSSProperties} />
              ))}
            </span>
          )}
          {(['waking', 'thinking', 'speaking'].includes(state) || finishing) && <BusyMark />}
          {state === 'offline' && <StatusMark state="down" />}
          {name}
        </p>
        {note !== undefined && <p className={styles.note}>{note}</p>}
      </div>

      {state === 'waking' && <WakingParts connected={connected} />}
      {state === 'listening' && (
        <>
          {heard !== '' && <p className={styles.heard}>{heard}</p>}
          <p className={styles.hint}>
            {finishing ? 'Lo estoy pasando a texto.' : 'Suelta y lo envío.'}
          </p>
        </>
      )}
      {state === 'thinking' && question !== undefined && (
        <p className={`${styles.heard} ${styles.question}`}>«{question}»</p>
      )}
      {caption !== undefined && (
        <p className={styles.caption} data-caption={state}>
          {caption}
        </p>
      )}
      <div className={styles.readOnly} aria-live="polite">
        {reply !== undefined && reply.timestamp === unspoken && reply.text}
      </div>
    </div>
  );
}

/**
 * Qué falta por despertar. De todo menos el servidor habla su primer informe,
 * y con él se acaba el arranque: hasta entonces falta.
 */
function WakingParts({ connected }: { connected: boolean }): JSX.Element {
  const parts = [
    { name: 'servidor', ready: connected },
    { name: 'modelo local', ready: false },
    { name: 'memoria', ready: false },
    { name: 'oído', ready: false },
  ];
  return (
    <ul className={styles.parts} aria-label="Lo que va despertando">
      {parts.map(({ name, ready }) => (
        <li key={name}>
          <StatusMark state={ready ? 'ok' : 'unknown'} />
          <span>{name}</span>
          <span className={styles.readOnly}>{ready ? ': listo' : ': falta'}</span>
        </li>
      ))}
    </ul>
  );
}
