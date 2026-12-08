export const NOTE_KINDS = ['topic', 'date'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const NOTE_STATES = ['open', 'closed', 'dropped'] as const;
export type NoteState = (typeof NOTE_STATES)[number];
export const NOTE_IMPORTANCES = ['low', 'normal', 'high'] as const;
export type NoteImportance = (typeof NOTE_IMPORTANCES)[number];

export interface Note {
  id: string;
  kind: NoteKind;
  text: string;
  state: NoteState;
  /** Día del calendario local, `AAAA-MM-DD`. Falta si no tiene. */
  dueOn?: string;
  yearly: boolean;
  importance: NoteImportance;
  sourceIds: string[];
  /** Instante en la forma que devuelve `toISOString()`. */
  createdAt: string;
  updatedAt: string;
  raisedAt?: string;
  raiseCount: number;
}

export type NoteChange =
  | {
      op: 'open';
      kind: NoteKind;
      text: string;
      dueOn?: string;
      yearly?: boolean;
      importance?: NoteImportance;
      sourceIds?: string[];
    }
  | {
      op: 'update';
      id: string;
      text?: string;
      dueOn?: string | null;
      yearly?: boolean;
      importance?: NoteImportance;
      sourceIds?: string[];
    }
  | { op: 'close'; id: string; state: 'closed' | 'dropped' };

/** El día del calendario local de ese instante, `AAAA-MM-DD`. */
export function localDay(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Comprueba que el día tiene el formato `AAAA-MM-DD` y existe. */
export function isNoteDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Suma o resta días de calendario sin depender del huso horario. */
export function addDays(day: string, days: number): string {
  const date = new Date(Date.UTC(2000, 0, 1));
  // Date.UTC interpreta los años 0 a 99 como 1900 a 1999.
  date.setUTCFullYear(
    Number(day.slice(0, 4)),
    Number(day.slice(5, 7)) - 1,
    Number(day.slice(8, 10)) + days,
  );
  const iso = date.toISOString();
  return iso.slice(0, iso.indexOf('T'));
}

/**
 * El día en que cae una fecha, visto desde `today`. Si no es anual, es `dueOn`.
 * Si es anual, es la primera vez que cae (en el año de `dueOn` o después) cuyo
 * plazo no ha pasado: vale ese día y los `validDays` siguientes. Un 29 de
 * febrero cae en 28 los años que no lo tienen.
 */
export function noteDay(dueOn: string, yearly: boolean, today: string, validDays = 2): string {
  if (!yearly || dueOn >= today) return dueOn;

  const cutoff = new Date(`${addDays(today, -validDays)}T00:00:00.000Z`);
  const original = new Date(`${dueOn}T00:00:00.000Z`);
  const year = Math.max(original.getUTCFullYear(), cutoff.getUTCFullYear());
  const month = original.getUTCMonth();
  const day = original.getUTCDate();
  const occurrence = new Date(original);
  occurrence.setUTCFullYear(year, month, day);
  if (occurrence.getUTCMonth() !== month) occurrence.setUTCDate(0);
  if (occurrence < cutoff) {
    occurrence.setUTCFullYear(year + 1, month, day);
    if (occurrence.getUTCMonth() !== month) occurrence.setUTCDate(0);
  }
  const iso = occurrence.toISOString();
  return iso.slice(0, iso.indexOf('T'));
}
