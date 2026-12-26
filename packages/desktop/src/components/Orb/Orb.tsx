/**
 * Orb — Shiro cuando no hay un modelo que la dibuje (ADR 0009).
 *
 * Un núcleo de luz blanca con su aro, un anillo de puntos y un halo. La
 * emoción cambia la intensidad y el pulso, no el color (ver `./glow.ts`). Al
 * hablar, el blanco se funde con el azul de su pelo, y la mezcla sigue el
 * volumen real de la voz.
 *
 * No se suscribe al EventBus: recibe todo por props. El volumen se escribe
 * directamente en la variable `--orb-voice` del nodo, sin pasar por el estado
 * de React: cambia en cada fotograma.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLipSync } from '../Avatar/useLipSync';
import { orbGlow, type OrbState } from './glow';
import type { OrbProps } from './types';
import styles from './Orb.module.css';

const STATE_NAME: Record<OrbState, string> = {
  waking: 'arrancando',
  offline: 'sin conexión',
  listening: 'escuchando',
  speaking: 'hablando',
  thinking: 'pensando',
  idle: 'en reposo',
};

function orbState({ presence, listening, speaking, thinking }: OrbProps): OrbState {
  if (presence === 'waking' || presence === 'offline') return presence;
  if (listening) return 'listening';
  if (speaking) return 'speaking';
  return thinking ? 'thinking' : 'idle';
}

/** Si la voz se oye ya: un audio que aún carga, o que se quedó sin datos, no cuenta. */
function useSounding(audio: HTMLAudioElement | null): boolean {
  const [sounding, setSounding] = useState(false);
  useEffect(() => {
    if (audio === null) return;
    const start = (): void => {
      setSounding(true);
    };
    const stop = (): void => {
      setSounding(false);
    };
    // El orbe puede montarse con la frase a medias, al volver de otra pantalla.
    if (!audio.paused && audio.currentTime > 0) start();
    audio.addEventListener('playing', start);
    audio.addEventListener('waiting', stop);
    audio.addEventListener('pause', stop);
    return () => {
      audio.removeEventListener('playing', start);
      audio.removeEventListener('waiting', stop);
      audio.removeEventListener('pause', stop);
      stop();
    };
  }, [audio]);
  return sounding;
}

export function Orb(props: OrbProps): JSX.Element {
  const { emotion = 'neutral', size = 280, audioElement = null } = props;
  const state = orbState(props);
  const { level, peak = level, pattern } = orbGlow(state, emotion, props.presence === 'deaf');

  const sounding = useSounding(audioElement);
  const root = useRef<HTMLDivElement>(null);
  const setVoice = useCallback((volume: number) => {
    root.current?.style.setProperty('--orb-voice', volume.toFixed(3));
  }, []);
  useLipSync({ audioElement, setMouthOpen: setVoice, enabled: state === 'speaking' });

  return (
    <div
      ref={root}
      className={styles.orb}
      style={
        {
          '--orb-size': `${String(size)}px`,
          '--orb-level': level,
          '--orb-peak': peak,
        } as React.CSSProperties
      }
      role="img"
      aria-label={`Shiro, ${STATE_NAME[state]}`}
      data-emotion={emotion}
      data-state={state}
      data-voiced={sounding}
      data-glow={pattern}
    >
      <span className={styles.halo} />
      <span className={styles.dots} />
      <span className={styles.ring} />
      <span className={styles.core}>
        <span className={styles.voice} />
      </span>
    </div>
  );
}
