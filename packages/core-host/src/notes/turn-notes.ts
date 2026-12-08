import { addDays, noteDay, type Note } from '@proyecto-shiro/core';

/** Cuántos apuntes entran en un turno del dueño (ADR 0037 §4). */
export const TURN_NOTES_MAX = 5;
/** Una fecha entra primero si cae de aquí a estos días. */
export const TURN_NOTES_SOON_DAYS = 7;

const importanceRank = { high: 0, normal: 1, low: 2 } satisfies Record<Note['importance'], number>;
const dayFormat = {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
} satisfies Intl.DateTimeFormatOptions;
const sameYearFormat = new Intl.DateTimeFormat('es-ES', dayFormat);
const otherYearFormat = new Intl.DateTimeFormat('es-ES', { ...dayFormat, year: 'numeric' });

/** Los apuntes que entran en el turno, en el orden en que se enseñan. */
export function pickTurnNotes(notes: readonly Note[], today: string, max = TURN_NOTES_MAX): Note[] {
  if (max <= 0) return [];

  const firstDay = addDays(today, -2);
  const lastDay = addDays(today, TURN_NOTES_SOON_DAYS);
  const nearby: { note: Note; day: string }[] = [];
  const rest: Note[] = [];

  for (const note of notes) {
    if (note.state !== 'open') continue;
    if (note.kind === 'date' && note.dueOn !== undefined) {
      const day = noteDay(note.dueOn, note.yearly, today);
      if (day >= firstDay && day <= lastDay) {
        nearby.push({ note, day });
        continue;
      }
    }
    rest.push(note);
  }

  nearby.sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      importanceRank[a.note.importance] - importanceRank[b.note.importance],
  );
  rest.sort(
    (a, b) =>
      importanceRank[a.importance] - importanceRank[b.importance] ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  return [...nearby.map(({ note }) => note), ...rest].slice(0, max);
}

function utcMidnight(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

function formatDay(day: string, today: string): string {
  const formatter = day.slice(0, 4) === today.slice(0, 4) ? sameYearFormat : otherYearFormat;
  return formatter.format(utcMidnight(day)).replace(',', '');
}

function formatDistance(day: string, today: string): string {
  const days = (utcMidnight(day).getTime() - utcMidnight(today).getTime()) / 86_400_000;
  if (days === 0) return 'hoy';
  if (days === 1) return 'mañana';
  if (days === -1) return 'ayer';
  return days > 1 ? `en ${String(days)} días` : `hace ${String(-days)} días`;
}

/** La línea de un apunte: su tipo, su día si lo lleva y su texto. */
export function formatNoteLine(note: Note, today: string): string {
  const noteText = note.text.replace(/[\r\n\u2028\u2029]+/gu, ' ');
  if (note.kind === 'date') {
    let label = 'Fecha';
    if (note.dueOn !== undefined) {
      const day = noteDay(note.dueOn, note.yearly, today);
      label += `, ${formatDay(day, today)} (${formatDistance(day, today)})`;
    }
    if (note.yearly) label += ', cada año';
    return `${label}: ${noteText}`;
  }

  const restriction =
    note.dueOn !== undefined && note.dueOn > today
      ? ` (no antes del ${formatDay(note.dueOn, today)})`
      : '';
  return `Tema${restriction}: ${noteText}`;
}

/** El bloque de contexto con esos apuntes, o `''` si no hay ninguno. */
export function formatTurnNotes(notes: readonly Note[], today: string): string {
  if (notes.length === 0) return '';

  return [
    'Apuntes tuyos sobre lo pendiente con el usuario (tenlos presentes; no los saques si no vienen a cuento):',
    ...notes.map((note) => `- ${formatNoteLine(note, today)}`),
  ].join('\n');
}
