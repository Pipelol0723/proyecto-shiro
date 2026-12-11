/**
 * Lo que los sentidos añaden a los datos del momento de un turno (ADR 0038
 * §5, uso 3): una línea por sentido, con lo que sabe en ese instante.
 *
 * Solo de los sentidos que contestan (`ok`) y que el dueño deja llegar a un
 * modelo (`in_context`). Las de un sentido privado son para turnos privados:
 * quien monta un turno público no las pide (§4), y pide aparte las de los
 * sentidos públicos, que hoy es solo el de OBS (ADR 0039 §2).
 *
 * Cada sentido tiene aquí quien lo cuenta. Uno sin entrada no llega a ningún
 * modelo: sus datos no se vuelcan tal cual.
 */
import type { Logger, SenseFacts } from '@proyecto-shiro/core';
import {
  computerSenseSpec,
  discordSenseSpec,
  musicSenseSpec,
  NO_PLAYER,
  NO_PROGRAM,
  NO_SCENE,
  obsSenseSpec,
  OTHER_PROGRAM,
  OTHER_SCENE,
} from '@proyecto-shiro/core/node';
import { formatElapsed } from '../pipeline/moment-context.js';
import { HANDS_OFF_KINDS } from './computer-signals.js';
import type { SenseHub, SenseReading } from './sense-hub.js';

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
  // Con un programa que se usa sin tocar el equipo no se cuenta el rato sin
  // tocarlo: el modelo lo leería como que el dueño se ha ido.
  if (HANDS_OFF_KINDS.has(kind)) return `En el equipo del usuario: ${front}.`;
  const idleFor = formatElapsed(idle * 60_000);
  return `En el equipo del usuario: ${front}; lleva ${idleFor} sin tocar el teclado ni el ratón.`;
}

/** La línea del sentido de la música. Sin música no hay línea: no hay nada que contar. */
export function describeMusic(facts: SenseFacts): string | undefined {
  const { playing, player } = facts;
  if (playing !== true || typeof player !== 'string') return undefined;
  if (player === '' || player === NO_PLAYER) return undefined;
  return `En el equipo del usuario suena música en ${player}.`;
}

/** La línea del sentido de Discord. Fuera de una llamada no hay línea. */
export function describeDiscord(facts: SenseFacts): string | undefined {
  return facts.in_call === true ? 'El usuario está en una llamada de Discord.' : undefined;
}

/** La línea del sentido de OBS. Sin directo no hay línea. */
export function describeObs(facts: SenseFacts): string | undefined {
  const { streaming, scene } = facts;
  if (streaming !== true || typeof scene !== 'string' || scene === '') return undefined;
  if (scene === NO_SCENE) return 'El usuario está emitiendo en directo.';
  const seen = scene === OTHER_SCENE ? 'otra escena' : scene;
  return `El usuario está emitiendo en directo; en la emisión se ve ${seen}.`;
}

/** Cómo cuenta cada sentido lo que sabe. */
const DESCRIBERS: ReadonlyMap<string, (facts: SenseFacts) => string | undefined> = new Map([
  [computerSenseSpec.id, describeComputer],
  [musicSenseSpec.id, describeMusic],
  [discordSenseSpec.id, describeDiscord],
  [obsSenseSpec.id, describeObs],
]);

/**
 * Las líneas de los sentidos para un turno. Con `only: 'public'`, solo las
 * de los sentidos públicos: las que puede llevar un turno público.
 */
export function senseMomentLines(readings: readonly SenseReading[], only?: 'public'): string[] {
  return readings.flatMap((reading) => {
    if (only === 'public' && reading.scope !== 'public') return [];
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

/**
 * Lo que el arranque da a quien monta un turno público: solo las líneas de
 * los sentidos públicos. Tampoco lanza.
 */
export function createPublicSenseLines({
  hub,
  logger,
}: {
  hub: Pick<SenseHub, 'all'>;
  logger: Logger;
}): () => readonly string[] {
  return () => {
    try {
      return senseMomentLines(hub.all(), 'public');
    } catch (err) {
      logger.warn('no se pudieron preparar los datos de los sentidos del turno', { err });
      return [];
    }
  };
}
