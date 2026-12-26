/**
 * Un mensaje del hilo: quién, a qué hora y qué dijo; debajo, las etiquetas
 * técnicas (hasta que tengan su sitio en el modo dev, RD-10) y lo que se puede
 * hacer con él.
 */

import { memo, useEffect, useState } from 'react';
import type { TriggerKind } from '@proyecto-shiro/core';
import { BusyMark } from '../../components/Marks';
import type { CompanionMessage, TurnStages } from '../../state/companion-reducer';
import { RepeatButton, Time, type ThreadActions } from './ThreadRows';
import styles from './ThreadMessage.module.css';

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

export interface ThreadMessageProps {
  message: CompanionMessage;
  /** Es lo que Shiro está diciendo ahora. */
  sounding: boolean;
  actions: ThreadActions;
}

export const ThreadMessage = memo(function ThreadMessage({
  message: msg,
  sounding,
  actions,
}: ThreadMessageProps): JSX.Element {
  const own = msg.role === 'user';
  return (
    <li
      className={`${styles.msg} ${own ? styles.user : styles.shiro}`}
      aria-current={sounding ? 'true' : undefined}
    >
      <div className={styles.head}>
        <span className={styles.role}>{own ? 'Tú' : 'Shiro'}</span>
        {!own && msg.origin === 'shiro' && (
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
        {sounding && <BusyMark />}
        <Time timestamp={msg.timestamp} />
      </div>
      <div className={styles.body}>{msg.text}</div>
      {!own && <TechnicalTags message={msg} />}
      <div className={styles.tools}>
        <CopyButton text={msg.text} />
        {!own && <RepeatButton text={msg.text} actions={actions} />}
      </div>
    </li>
  );
});

function TechnicalTags({
  message: { tier, latencyMs, voiceReadyMs, stages, emotion },
}: {
  message: CompanionMessage;
}): JSX.Element | null {
  if ([tier, latencyMs, voiceReadyMs, emotion].every((value) => value === undefined)) return null;
  return (
    <div className={styles.tags}>
      {tier !== undefined && <span>{tier}</span>}
      {latencyMs !== undefined && (
        <span title="Tiempo hasta tener el texto de la respuesta">{latencyMs}ms</span>
      )}
      {voiceReadyMs !== undefined && (
        <span title={describeStages(stages, voiceReadyMs)}>voz {voiceReadyMs}ms</span>
      )}
      {emotion !== undefined && <span>{emotion}</span>}
    </div>
  );
}

/** Cuánto se queda dicho cómo fue la copia. */
const COPIED_MS = 2_000;

function CopyButton({ text }: { text: string }): JSX.Element {
  const [label, setLabel] = useState('Copiar');
  useEffect(() => {
    if (label === 'Copiar') return;
    const timer = setTimeout(() => {
      setLabel('Copiar');
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [label]);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setLabel('Copiado');
    } catch {
      // Sin permiso, o en una página que no es segura: allí no hay portapapeles.
      setLabel('No pude copiar');
    }
  }

  return (
    <button
      type="button"
      className={styles.copy}
      onClick={() => {
        void copy();
      }}
    >
      {label}
    </button>
  );
}
