/**
 * ChatPanel — historial de conversación colapsable.
 *
 * Lateral derecho. Lista los mensajes (user + shiro) con un chip
 * indicando origen, tier, latencia y emoción si están disponibles. Se abre
 * por el último mensaje y sigue a los nuevos, salvo que se haya subido a leer.
 */

import { useEffect, useLayoutEffect, useRef } from 'react';
import type { TriggerKind } from '@proyecto-shiro/core';
import type { CompanionMessage, TurnStages } from '../../state/companion-reducer';
import styles from './ChatPanel.module.css';

export interface ChatPanelProps {
  history: readonly CompanionMessage[];
  open: boolean;
  onToggle: () => void;
}

/** Nombre de cada etapa del turno, en el orden en que ocurren. */
const STAGE_LABELS: [keyof TurnStages, string][] = [
  ['route', 'elegir modelo'],
  ['context', 'memoria'],
  ['llm', 'respuesta'],
  ['persist', 'guardar'],
  ['tts', 'voz'],
];

const TRIGGER_TITLES: Record<TriggerKind, string> = {
  greeting: 'Lo dijo por su cuenta, al abrir la app.',
  return: 'Lo dijo por su cuenta, al verte volver.',
  silence: 'Lo dijo por su cuenta, tras un rato de silencio.',
  date: 'Lo dijo por su cuenta, por una fecha que tenía apuntada.',
  topic: 'Lo dijo por su cuenta, para retomar algo que tenía apuntado.',
  opinion: 'Lo dijo por su cuenta, para opinar sobre lo que hablabais.',
  break: 'Lo dijo por su cuenta, para proponerte un descanso.',
  improve: 'Lo dijo por su cuenta, para proponer una mejora de sí misma.',
  reminder: 'Un aviso que le pediste.',
};

/** El desglose del turno para el texto emergente: «elegir modelo 120 ms · memoria 35 ms · …». */
function describeStages(stages: TurnStages | undefined, totalMs: number): string {
  const intro = 'Tiempo hasta tener lista la voz de la respuesta';
  if (stages === undefined) return intro;
  const parts = STAGE_LABELS.filter(([stage]) => stages[stage] !== undefined).map(
    ([stage, label]) => `${label} ${String(stages[stage])} ms`,
  );
  // Lo que no es de ninguna etapa, para que la suma cuadre con el total.
  const measured = STAGE_LABELS.reduce((sum, [stage]) => sum + (stages[stage] ?? 0), 0);
  if (totalMs > measured) parts.push(`resto ${String(totalMs - measured)} ms`);
  return parts.length === 0 ? intro : `${intro}: ${parts.join(' · ')}`;
}

/** A cuánto del final se sigue contando como estar abajo. */
const NEAR_END_PX = 40;

export function ChatPanel({ history, open, onToggle }: ChatPanelProps): JSX.Element {
  const list = useRef<HTMLOListElement>(null);
  const atEnd = useRef(true);
  const seen = useRef(0);

  useLayoutEffect(() => {
    // Al abrirlo, con la lista vacía y al mandar un mensaje se va al final aunque
    // se hubiera subido. Que el servidor acepte el mensaje también cambia la
    // lista, pero no la alarga: eso no mueve a quien está leyendo.
    const sent = history.length > seen.current && history.at(-1)?.role === 'user';
    if (!open || history.length === 0 || sent) atEnd.current = true;
    seen.current = history.length;
    if (list.current !== null && atEnd.current) list.current.scrollTop = list.current.scrollHeight;
  }, [history, open]);

  // Si el panel encoge, el navegador conserva la posición y el último mensaje
  // se queda por debajo del borde.
  useEffect(() => {
    const el = list.current;
    if (el === null) return;
    const observer = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [open]);

  return (
    <aside
      className={`${styles.panel} ${open ? styles.open : styles.closed}`}
      aria-label="Historial"
    >
      <button type="button" className={styles.toggle} onClick={onToggle} aria-expanded={open}>
        {open ? 'Cerrar chat' : 'Abrir chat'}
        <span className={styles.count}>{history.length}</span>
      </button>
      {open && (
        <ol
          ref={list}
          className={styles.list}
          onScroll={({ currentTarget: el }) => {
            atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END_PX;
          }}
        >
          {history.length === 0 && (
            <li className={styles.empty}>Aún no hay mensajes. Probá hablar o escribir.</li>
          )}
          {history.map((msg, i) => (
            <li
              // Histórico es append-only; índice es suficiente como key.
              key={`${msg.timestamp}-${String(i)}`}
              className={`${styles.msg} ${msg.role === 'user' ? styles.user : styles.shiro}`}
            >
              <div className={styles.head}>
                <span className={styles.role}>{msg.role === 'user' ? 'Tú' : 'Shiro'}</span>
                {msg.role === 'shiro' && msg.origin === 'shiro' && (
                  <span
                    className={styles.tag}
                    title={
                      msg.trigger === undefined
                        ? 'Lo dijo por su cuenta, sin que le escribieras.'
                        : TRIGGER_TITLES[msg.trigger.kind]
                    }
                  >
                    {msg.trigger?.kind === 'reminder' ? 'recordatorio' : 'por su cuenta'}
                  </span>
                )}
                {msg.tier && <span className={styles.tag}>{msg.tier}</span>}
                {msg.latencyMs !== undefined && (
                  <span className={styles.tag} title="Tiempo hasta tener el texto de la respuesta">
                    {msg.latencyMs}ms
                  </span>
                )}
                {msg.voiceReadyMs !== undefined && (
                  <span className={styles.tag} title={describeStages(msg.stages, msg.voiceReadyMs)}>
                    voz {msg.voiceReadyMs}ms
                  </span>
                )}
                {msg.emotion && msg.role === 'shiro' && (
                  <span className={styles.tag}>{msg.emotion}</span>
                )}
              </div>
              <div className={styles.body}>{msg.text}</div>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
