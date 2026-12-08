import { addDays, localDay, noteDay, type Note, type SpontaneousKind } from '@proyecto-shiro/core';
import { NOTE_LIMITS } from '@proyecto-shiro/core/node';

/** Horas sin cambios para retomar un tema que no tiene «no antes del» (ADR 0037 §5). */
export const TOPIC_QUIET_HOURS = 12;

export interface DueSituation {
  /** Ahora. El día de hoy es `localDay(now)`. */
  now: Date;
  /** Los tipos de disparo que deja pasar el regulador; un apunte solo cuenta si está el suyo. */
  kinds: ReadonlySet<SpontaneousKind>;
  /** Apuntes aplazados: su id y el primer día en que vuelven a mirarse (`NoteStore.deferrals()`). */
  deferrals?: Readonly<Record<string, string>>;
}

const kindRank = { date: 0, topic: 1 } satisfies Record<Note['kind'], number>;
const importanceRank = { high: 0, normal: 1, low: 2 } satisfies Record<Note['importance'], number>;

/** ¿Le toca ahora a ese apunte? */
export function isDue(note: Note, { now, kinds, deferrals }: DueSituation): boolean {
  if (note.state !== 'open' || !kinds.has(note.kind)) return false;

  const today = localDay(now);
  const deferredUntil = deferrals?.[note.id];
  if (deferredUntil !== undefined && deferredUntil > today) return false;

  const raisedOn = note.raisedAt === undefined ? undefined : localDay(new Date(note.raisedAt));
  if (note.kind === 'date') {
    if (note.dueOn === undefined) return false;
    const day = noteDay(note.dueOn, note.yearly, today, NOTE_LIMITS.dateValidDays);
    if (today < day || today > addDays(day, NOTE_LIMITS.dateValidDays)) return false;
    return raisedOn === undefined || raisedOn < day || (today > day && raisedOn === day);
  }

  if (note.raiseCount >= NOTE_LIMITS.topicRaiseMax) return false;
  if (raisedOn !== undefined && today < addDays(raisedOn, NOTE_LIMITS.topicRaiseGapDays)) {
    return false;
  }
  if (note.dueOn !== undefined) return today >= note.dueOn;

  return now.getTime() - Date.parse(note.updatedAt) >= TOPIC_QUIET_HOURS * 60 * 60 * 1000;
}

/** El apunte que toca sacar ahora, o `undefined` si a ninguno le toca. */
export function pickDueNote(notes: readonly Note[], situation: DueSituation): Note | undefined {
  return notes.filter((note) => isDue(note, situation)).sort(compareNotes)[0];
}

function compareNotes(a: Note, b: Note): number {
  return (
    kindRank[a.kind] - kindRank[b.kind] ||
    importanceRank[a.importance] - importanceRank[b.importance] ||
    a.createdAt.localeCompare(b.createdAt)
  );
}
