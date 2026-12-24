/**
 * Los textos de la sección de sentidos de Sistema: el nombre de cada sentido,
 * su estado y lo que sabe, dicho al dueño.
 */

import type { SenseFacts, SenseStatus } from '@proyecto-shiro/core';
import type { MarkState } from '../../components/Marks';
import type { SenseReport } from '../../state/sense-report';

export const STATUS_LABELS: Record<SenseStatus, string> = {
  ok: 'en marcha',
  unknown: 'sin datos todavía',
  failing: 'no funciona',
};

/** El cuadrado que acompaña a cada estado. */
export const STATUS_MARKS: Record<SenseStatus, MarkState> = {
  ok: 'ok',
  unknown: 'unknown',
  failing: 'down',
};

// Los valores del sentido del equipo para «ninguna ventana» y «un programa
// que no está en la tabla», y las clases de programa que tienen nombre.
const NO_PROGRAM = 'none';
const OTHER_PROGRAM = 'other';
const KIND_LABELS: ReadonlyMap<unknown, string> = new Map([
  ['work', 'trabajo'],
  ['game', 'un juego'],
  ['call', 'una llamada'],
  ['video', 'vídeo'],
]);
// Con estas clases delante, un rato sin tocar el equipo no dice nada: el
// servidor tampoco se lo cuenta al modelo (`sense-context.ts`).
const HANDS_OFF_KINDS: ReadonlySet<unknown> = new Set(['game', 'call', 'video']);
/** Un año. Más que eso no es una lectura: el contador de Windows da la vuelta a los 49 días. */
const MAX_IDLE_MINUTES = 366 * 24 * 60;

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${String(count)} ${many}`;
}

function formatIdle(minutes: number): string {
  const whole = Math.floor(minutes);
  if (whole < 60) return plural(whole, 'minuto', 'minutos');
  const hours = plural(Math.floor(whole / 60), 'hora', 'horas');
  const rest = whole % 60;
  return rest === 0 ? hours : `${hours} y ${plural(rest, 'minuto', 'minutos')}`;
}

/** Lo que sabe el sentido del equipo, dicho al dueño. `undefined` si los datos no se entienden. */
export function describeComputer(facts: SenseFacts): string | undefined {
  const { program, kind, idle_minutes: idle } = facts;
  if (typeof program !== 'string' || program === '') return undefined;
  if (typeof idle !== 'number' || !(idle >= 0 && idle <= MAX_IDLE_MINUTES)) return undefined;

  let front = 'No tienes ninguna ventana delante';
  if (program !== NO_PROGRAM) {
    front =
      program === OTHER_PROGRAM
        ? 'Tienes delante un programa que no está en tu tabla'
        : `Tienes delante ${program}`;
    const label = KIND_LABELS.get(kind);
    if (label !== undefined) front += ` (${label})`;
  }
  if (idle < 1) return `${front}. Estás tocando el teclado o el ratón.`;
  if (HANDS_OFF_KINDS.has(kind)) return `${front}.`;
  return `${front}. Llevas ${formatIdle(idle)} sin tocar el teclado ni el ratón.`;
}

// El valor del sentido de la música para «no suena ningún reproductor».
const NO_PLAYER = 'none';

/** Lo que sabe el sentido de la música, dicho al dueño. `undefined` si los datos no se entienden. */
export function describeMusic(facts: SenseFacts): string | undefined {
  const { playing, player } = facts;
  if (typeof playing !== 'boolean') return undefined;
  if (!playing) return 'No suena música.';
  if (typeof player !== 'string' || player === '' || player === NO_PLAYER) return undefined;
  return `Suena música en ${player}.`;
}

/** Lo que sabe el sentido de Discord, dicho al dueño. `undefined` si los datos no se entienden. */
export function describeDiscord(facts: SenseFacts): string | undefined {
  const { in_call: inCall } = facts;
  if (typeof inCall !== 'boolean') return undefined;
  return inCall ? 'Estás en una llamada de Discord.' : 'No estás en ninguna llamada de Discord.';
}

// Los valores del sentido de OBS para «ninguna escena» y «una escena que no
// está en la tabla».
const NO_SCENE = 'none';
const OTHER_SCENE = 'other';

/** Lo que sabe el sentido de OBS, dicho al dueño. `undefined` si los datos no se entienden. */
export function describeObs(facts: SenseFacts): string | undefined {
  const { streaming, scene, shiro_muted: muted } = facts;
  if (typeof streaming !== 'boolean' || typeof scene !== 'string' || scene === '') return undefined;
  if (muted !== undefined && typeof muted !== 'boolean') return undefined;

  let text = streaming ? 'Estás emitiendo.' : 'No estás emitiendo.';
  if (scene !== NO_SCENE) {
    const shown = scene === OTHER_SCENE ? 'una escena que no está en tu tabla' : scene;
    text += streaming ? ` Se ve ${shown}.` : ` En OBS está puesta ${shown}.`;
  }
  if (muted === true) text += ' La voz de Shiro está silenciada en OBS.';
  return text;
}

const OBS_FAILING =
  'No se puede leer. Revisa el puerto y la contraseña del servidor WebSocket de OBS y, si le diste una fuente de audio, su nombre.';

// Los tres leen de Windows con una librería que el binario instalado no lleva.
const WINDOWS_ONLY =
  'No se puede leer. Solo funciona en Windows, y todavía no con el binario instalado.';

interface SenseCopy {
  name: string;
  describe: (facts: SenseFacts) => string | undefined;
  /** Qué mirar si no funciona. */
  failing: string;
  /**
   * Un sentido público: lo que sabe ya lo ve quien mira un directo, así que
   * se enseña también con un modo público puesto (ADR 0039 §2).
   */
  public?: boolean;
}

const SENSES: ReadonlyMap<string, SenseCopy> = new Map([
  [
    'computer',
    {
      name: 'El equipo',
      describe: describeComputer,
      failing: WINDOWS_ONLY,
    },
  ],
  ['music', { name: 'La música', describe: describeMusic, failing: WINDOWS_ONLY }],
  ['discord', { name: 'Discord', describe: describeDiscord, failing: WINDOWS_ONLY }],
  ['obs', { name: 'OBS', describe: describeObs, failing: OBS_FAILING, public: true }],
]);

export function senseDetail(
  { id, status, facts }: SenseReport,
  hidden: boolean,
): string | undefined {
  const copy = SENSES.get(id);
  if (status === 'failing') return copy?.failing ?? 'No se puede leer ahora mismo.';
  if (status !== 'ok' || facts === undefined) return undefined;
  if (hidden && copy?.public !== true) return undefined;
  return copy?.describe(facts);
}

/** Si lo que sabe un sentido se calla con un modo público puesto. */
export function isPrivateSense(id: string): boolean {
  return SENSES.get(id)?.public !== true;
}

/** El nombre que la app da a un sentido. `undefined` si no lo conoce. */
export function senseName(id: string): string | undefined {
  return SENSES.get(id)?.name;
}
