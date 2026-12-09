/**
 * Los datos de un turno propio (ADR 0036 §7): qué lo disparó y lo último que
 * Shiro dijo por su cuenta, para que no se repita. También le recuerda que
 * puede callar.
 *
 * Van con el contexto del turno, no en el prompt del personaje: los monta el
 * servidor y cambian en cada turno. Los pendientes, que el ADR pone en este
 * mismo bloque, llegan con los encargos, en IN-6.
 *
 * Una propuesta (opinar, proponer un descanso o una mejora propia, IN-9)
 * lleva además qué se le pide: su motivo solo no basta para saber qué decir.
 */

import {
  isOwnTurnEntry,
  isReminderEntry,
  noteDay,
  PROPOSAL_KINDS,
  type MemoryEntry,
  type MomentKind,
  type Note,
  type OccasionKind,
  type ProposalKind,
  type SpontaneousKind,
} from '@proyecto-shiro/core';
import { formatNoteLine } from '../notes/turn-notes.js';

/** Un apunte que se saca en una ocasión (ADR 0037 §5). */
export interface NoteMotive {
  occasion: OccasionKind;
  note: Note;
}

/**
 * Por qué se abre un turno espontáneo: por un momento solo (una ocasión o una
 * propuesta) o por un apunte que se saca en una ocasión.
 */
export type Motive = MomentKind | NoteMotive;

/** El tipo de disparo del momento o del apunte. */
export function motiveKind(motive: Motive): SpontaneousKind {
  return typeof motive === 'string' ? motive : motive.note.kind;
}

/** El momento de ese motivo: él mismo, o la ocasión en la que sale el apunte. */
export function motiveOccasion(motive: Motive): MomentKind {
  return typeof motive === 'string' ? motive : motive.occasion;
}

/** Cuántos comentarios propios se le recuerdan al modelo. */
export const OWN_COMMENTS_LIMIT = 3;

/** Lo que el modelo recibe como mensaje en un turno propio: nadie le ha escrito. */
export const OWN_TURN_PROMPT =
  '(Nadie te ha escrito: este turno lo abres tú. Lee «Turno propio» en el contexto.)';

export const TRIGGER_REASONS: Record<MomentKind, string> = {
  greeting: 'el usuario acaba de abrir la app',
  return: 'el usuario vuelve tras un rato sin estar',
  silence: 'hace rato que nadie dice nada',
  opinion: 'la conversación se ha parado hace unos minutos',
  break: 'el usuario lleva mucho rato seguido con la app a la vista, sin un descanso',
  improve:
    'varias de tus últimas respuestas al usuario han fallado o han salido por el modelo de reserva',
};

const SILENT = 'calla: responde con "silent" en true y deja "text" vacío.';
const BRIEF = '- Si hablas, sé breve y no repitas lo que ya dijiste por tu cuenta.';

/**
 * Qué se le pide en cada propuesta. Una mejora propia se propone solo de
 * palabra: decidirla y arrancarla sigue siendo del dueño (ADR 0023).
 */
const PROPOSAL_GUIDES: Record<ProposalKind, readonly string[]> = {
  opinion: [
    '- Si sobre lo último que se habló tienes algo tuyo que decir (una opinión, algo en lo que no estás de acuerdo o una propuesta), dilo.',
    `- Si no tienes nada tuyo que añadir, ${SILENT}`,
    '- Si hablas, sé breve, no resumas lo ya dicho y no repitas lo que ya dijiste por tu cuenta.',
  ],
  break: [
    '- Proponle un descanso, a tu manera y sin sermonear.',
    `- Si no viene a cuento, o ya se lo propusiste hace poco, ${SILENT}`,
    BRIEF,
  ],
  improve: [
    '- Cuéntale esos fallos y propón, solo de palabra, mirar qué pasa. Tú no puedes arreglarlo ni empezar nada: mejorarte lo decide y lo arranca el usuario.',
    `- Si ya se habló de esos fallos, ${SILENT}`,
    BRIEF,
  ],
};

function isProposal(motive: Motive): motive is ProposalKind {
  return typeof motive === 'string' && PROPOSAL_KINDS.some((kind) => kind === motive);
}

/**
 * Los textos de lo último que Shiro dijo por su cuenta, del más antiguo al más
 * reciente. Un recordatorio no cuenta: lo dijo porque se lo pidieron.
 */
export function lastOwnComments(recent: readonly MemoryEntry[]): string[] {
  return recent
    .filter((entry) => isOwnTurnEntry(entry) && !isReminderEntry(entry))
    .slice(-OWN_COMMENTS_LIMIT)
    .map((entry) => entry.text);
}

function noteReason(note: Note, today: string): string {
  if (note.kind === 'topic') return ', y tienes apuntado un tema que quedó a medias: retómalo.';
  if (note.dueOn !== undefined) {
    const day = noteDay(note.dueOn, note.yearly, today);
    if (day === today) {
      return ', y tienes apuntada una fecha que es hoy: no sabes si ya pasó o si aún falta.';
    }
    if (day < today) return ', y tienes apuntada una fecha que ya pasó: pregunta cómo salió.';
  }
  return ', y tienes apuntada una fecha.';
}

/** El bloque de datos de un turno propio (ADR 0036 §7). */
export function formatOwnTurn({
  motive,
  ownComments,
  today,
}: {
  motive: Motive;
  ownComments: readonly string[];
  today: string;
}): string {
  const note = typeof motive === 'string' ? undefined : motive.note;
  const reason = TRIGGER_REASONS[motiveOccasion(motive)];
  const lines = [
    'Turno propio (lo abres tú; nadie te ha escrito):',
    `- Motivo: ${reason}${note === undefined ? '.' : noteReason(note, today)}`,
  ];
  if (note !== undefined) lines.push(`- Tu apunte: ${formatNoteLine(note, today)}`);
  if (ownComments.length > 0) {
    const quoted = ownComments.map((comment) => `«${comment}»`).join('; ');
    lines.push(`- Lo último que dijiste por tu cuenta: ${quoted}.`);
  }
  if (isProposal(motive)) {
    lines.push(...PROPOSAL_GUIDES[motive]);
  } else if (note === undefined) {
    lines.push(`- Si ahora no tienes nada que merezca la pena decir, ${SILENT}`, BRIEF);
  } else {
    lines.push(
      `- Si ya no viene a cuento, o ya se habló de ello, ${SILENT}`,
      '- Si hablas, sé breve, saca solo ese apunte con tus palabras y no repitas lo que ya dijiste por tu cuenta.',
    );
  }
  return lines.join('\n');
}
