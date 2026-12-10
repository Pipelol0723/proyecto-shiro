/**
 * Lo que las reglas del servidor le preguntan al sentido de Discord (ADR 0038
 * §5, usos 1 y 2): si el dueño está en una llamada.
 *
 * El sentido del equipo solo sabe de una llamada cuando su programa está
 * delante. Este lo sabe también con Discord detrás de un juego: mira si
 * Discord tiene un micrófono abierto.
 *
 * Sin datos (el sentido apagado, en `unknown` o en `failing`) no dice nada:
 * Shiro no calla por una señal que no tiene (§6). Vale también con
 * `in_context: false`, que quita los datos de los modelos y no de las reglas.
 */
import { discordSenseSpec } from '@proyecto-shiro/core/node';
import type { SenseHub } from './sense-hub.js';

export interface DiscordSignals {
  /** El dueño está en una llamada de Discord. */
  inCall(): boolean;
}

/** Pregunta al objeto de estado cada vez: no se queda con una lectura vieja. */
export function discordSignals(hub: Pick<SenseHub, 'get'>): DiscordSignals {
  return {
    inCall() {
      const reading = hub.get(discordSenseSpec.id);
      return reading?.status === 'ok' && reading.facts?.in_call === true;
    },
  };
}
