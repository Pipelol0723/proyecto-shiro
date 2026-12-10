/**
 * Lo que las reglas del servidor le preguntan al sentido del equipo (ADR 0038
 * §5, usos 1 y 2): si da al dueño por ausente y si está en una llamada.
 *
 * Sin datos (el sentido apagado, en `unknown` o en `failing`) no dice nada:
 * Shiro ni calla ni da al dueño por ausente por una señal que no tiene (§6).
 *
 * Valen también con `in_context: false`. Ese ajuste quita los datos de los
 * modelos, no de las reglas (§9).
 */
import { computerSenseSpec, type ProgramKind } from '@proyecto-shiro/core/node';
import type { SenseHub } from './sense-hub.js';

/**
 * Programas que se usan sin tocar el teclado ni el ratón: una llamada, un
 * vídeo, un juego con mando. Con uno de ellos delante, no tocar el equipo no
 * es haberse ido.
 */
export const HANDS_OFF_KINDS: ReadonlySet<unknown> = new Set<ProgramKind>([
  'call',
  'video',
  'game',
]);

export interface ComputerSignals {
  /**
   * El equipo da al dueño por ausente: lleva un rato sin tocarlo y lo que
   * tiene delante no es de los programas que se usan sin tocarlo.
   */
  away(): boolean;
  /** Tiene delante un programa que el dueño marcó como llamada. */
  inCall(): boolean;
}

/** Pregunta al objeto de estado cada vez: no se queda con una lectura vieja. */
export function computerSignals(hub: Pick<SenseHub, 'get'>): ComputerSignals {
  const facts = () => {
    const reading = hub.get(computerSenseSpec.id);
    return reading?.status === 'ok' ? reading.facts : undefined;
  };
  return {
    away() {
      const current = facts();
      return current?.active === false && !HANDS_OFF_KINDS.has(current.kind);
    },
    inCall() {
      return facts()?.kind === 'call';
    },
  };
}
