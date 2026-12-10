/**
 * Lo que los sentidos añaden a los datos del momento de un turno (ADR 0038
 * §5, uso 3): una línea por sentido, con lo que sabe en ese instante.
 *
 * Solo de los sentidos que contestan (`ok`) y que el dueño deja llegar a un
 * modelo (`in_context`). Son para turnos privados: quien monta un turno
 * público no las pide (§4).
 *
 * Cada sentido tiene aquí quien lo cuenta. Uno sin entrada no llega a ningún
 * modelo: sus datos no se vuelcan tal cual.
 */
import type { Logger, SenseFacts } from '@proyecto-shiro/core';
import { computerSenseSpec, NO_PROGRAM, OTHER_PROGRAM } from '@proyecto-shiro/core/node';
import { formatElapsed } from '../pipeline/moment-context.js';
import type { SenseHub, SenseReading } from './sense-hub.js';

/**
 * Programas que se usan sin tocar el equipo. Con uno delante, el rato sin
 * tocarlo no dice nada del dueño y no se cuenta: el modelo lo leería como que
 * se ha ido.
 */
const HANDS_OFF_KINDS: ReadonlySet<unknown> = new Set(['call', 'video', 'game']);

const KIND_LABELS: ReadonlyMap<unknown, string> = new Map([
  ['work', 'trabajo'],
  ['game', 'un juego'],
  ['call', 'una llamada'],
  ['video', 'vídeo'],
]);

/** La línea del sentido del equipo. `undefined` si los datos no son los suyos. */
export function describeComputer(facts: SenseFacts): string | undefined {
  const { program, kind, idle_minutes: idle } = facts;
  if (typeof program !== 'string' || typeof kind !== 'string' || typeof idle !== 'number') {
    return undefined;
  }
  if (program === '' || !Number.isFinite(idle) || idle < 0) return undefined;
  let front = 'no tiene ninguna ventana delante';
  if (program !== NO_PROGRAM) {
    front = `tiene delante ${program === OTHER_PROGRAM ? 'otro programa' : program}`;
    const label = KIND_LABELS.get(kind);
    if (label !== undefined) front += ` (${label})`;
  }
  if (idle < 1) return `En el equipo del usuario: ${front}; está tocando el teclado o el ratón.`;
  if (HANDS_OFF_KINDS.has(kind)) return `En el equipo del usuario: ${front}.`;
  const idleFor = formatElapsed(idle * 60_000);
  return `En el equipo del usuario: ${front}; lleva ${idleFor} sin tocar el teclado ni el ratón.`;
}

/** Cómo cuenta cada sentido lo que sabe. */
const DESCRIBERS: ReadonlyMap<string, (facts: SenseFacts) => string | undefined> = new Map([
  [computerSenseSpec.id, describeComputer],
]);

/** Las líneas de los sentidos para un turno privado. */
export function senseMomentLines(readings: readonly SenseReading[]): string[] {
  return readings.flatMap((reading) => {
    if (reading.status !== 'ok' || reading.facts === undefined || !reading.inContext) return [];
    const line = DESCRIBERS.get(reading.id)?.(reading.facts);
    return line === undefined ? [] : [line];
  });
}

/**
 * Lo que el arranque da a quien monta un turno. No lanza: si algo falla al
 * preparar las líneas, el turno sale sin ellas.
 *
 * Con un modo público puesto (`hidden`) no da ninguna, tampoco a quien no
 * mira el ámbito de su turno, como el juicio barato.
 */
export function createSenseLines({
  hub,
  hidden,
  logger,
}: {
  hub: Pick<SenseHub, 'all'>;
  hidden?: () => boolean;
  logger: Logger;
}): () => readonly string[] {
  return () => {
    try {
      if (hidden?.() === true) return [];
      return senseMomentLines(hub.all());
    } catch (err) {
      logger.warn('no se pudieron preparar los datos de los sentidos del turno', { err });
      return [];
    }
  };
}
