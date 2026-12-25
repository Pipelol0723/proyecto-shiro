/**
 * Props del componente `<Avatar>`.
 *
 * Mismo contrato que `<Orb>` (ADR 0009) — el Avatar es drop-in
 * replacement: cualquier consumidor que pase emoción / speaking /
 * listening / thinking / size recibe el render correcto sin saber si
 * va a salir un orbe o un Live2D.
 */

import type { Emotion } from '@proyecto-shiro/core';
import type { OrbPresence } from '../Orb';

export interface AvatarProps {
  emotion?: Emotion;
  speaking?: boolean;
  listening?: boolean;
  thinking?: boolean;
  /** Despierta, arrancando, sin conexión o sin oído. Hoy solo lo pinta el Orbe. */
  presence?: OrbPresence;
  size?: number;
  /**
   * El `<audio>` del TTS que está sonando (lo expone `useTtsPlayback`),
   * para la boca del avatar (ADR 0021 §5) y el azul del Orbe.
   * `null` = nada sonando o cliente muteado → boca cerrada.
   */
  audioElement?: HTMLAudioElement | null;
}
