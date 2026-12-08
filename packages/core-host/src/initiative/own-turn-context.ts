/**
 * Los datos de un turno propio (ADR 0036 §7): qué lo disparó y lo último que
 * Shiro dijo por su cuenta, para que no se repita. También le recuerda que
 * puede callar.
 *
 * Van con el contexto del turno, no en el prompt del personaje: los monta el
 * servidor y cambian en cada turno. Los pendientes, que el ADR pone en este
 * mismo bloque, llegan con los encargos, en IN-6.
 */

import {
  isOwnTurnEntry,
  isReminderEntry,
  noteDay,
  type MemoryEntry,
  type Note,
  type OccasionKind,
  type SpontaneousKind,
} from '@proyecto-shiro/core';
import { formatNoteLine } from '../notes/turn-notes.js';

/** Un apunte que se saca en una ocasión (ADR 0037 §5). */
export interface NoteMotive {
  occasion: OccasionKind;
  note: Note;
}

/** Por qué se abre un turno espontáneo: por la ocasión o por un apunte que se saca en ella. */
export type Motive = OccasionKind | NoteMotive;

/** El tipo de disparo de la ocasión o del apunte. */
export function motiveKind(motive: Motive): SpontaneousKind {
  return typeof motive === 'string' ? motive : motive.note.kind;
}

/** La ocasión de ese motivo. */
export function motiveOccasion(motive: Motive): OccasionKind {
  return typeof motive === 'string' ? motive : motive.occasion;
}

/** Cuántos comentarios propios se le recuerdan al modelo. */
export const OWN_COMMENTS_LIMIT = 3;

/** Lo que el modelo recibe como mensaje en un turno propio: nadie le ha escrito. */
export const OWN_TURN_PROMPT =
  '(Nadie te ha escrito: este turno lo abres tú. Lee «Turno propio» en el contexto.)';

export const TRIGGER_REASONS: Record<OccasionKind, string> = {
  greeting: 'el usuario acaba de abrir la app',
  return: 'el usuario vuelve tras un rato sin estar',
  silence: 'hace rato que nadie dice nada',
};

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
  if (note === undefined) {
    lines.push(
      '- Si ahora no tienes nada que merezca la pena decir, calla: responde con "silent" en true y deja "text" vacío.',
      '- Si hablas, sé breve y no repitas lo que ya dijiste por tu cuenta.',
    );
  } else {
    lines.push(
      '- Si ya no viene a cuento, o ya se habló de ello, calla: responde con "silent" en true y deja "text" vacío.',
      '- Si hablas, sé breve, saca solo ese apunte con tus palabras y no repitas lo que ya dijiste por tu cuenta.',
    );
  }
  return lines.join('\n');
}
