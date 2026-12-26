/**
 * Tipos del Orb. `Emotion` viene del core (entry browser-safe — ADR 0011).
 */

import type { Emotion } from '@proyecto-shiro/core';

export type { Emotion };

/**
 * Cómo está Shiro, aparte del turno: despierta, arrancando, sin conexión con
 * su servidor o sin nadie que le transcriba lo que oye.
 */
export type OrbPresence = 'awake' | 'waking' | 'offline' | 'deaf';

export interface OrbProps {
  emotion?: Emotion;
  speaking?: boolean;
  listening?: boolean;
  thinking?: boolean;
  presence?: OrbPresence;
  size?: number;
  /** El `<audio>` que suena, para que el azul siga a la voz. `null` = ninguno. */
  audioElement?: HTMLAudioElement | null;
}
