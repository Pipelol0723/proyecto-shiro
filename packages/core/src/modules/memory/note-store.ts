import { randomUUID } from 'node:crypto';
import type { Database as DatabaseInstance, Statement } from 'better-sqlite3';
import { z } from 'zod';
import {
  NOTE_IMPORTANCES,
  NOTE_KINDS,
  addDays,
  isNoteDay,
  localDay,
  type Note,
  type NoteImportance,
  type NoteKind,
  type NoteState,
} from '../../types/notes.js';

export interface NoteLimits {
  /** Caracteres de un apunte. */
  textMax: number;
  /** Apuntes abiertos a la vez. */
  openMax: number;
  /** Hasta cuántos días vista puede ir `dueOn`. */
  dueMaxDays: number;
  /** Cuántas entradas de origen guarda un apunte. */
  sourceIdsMax: number;
  /** Días sin cambios tras los que un tema se descarta. */
  topicDropDays: number;
  /** Días que vale una fecha después del suyo. */
  dateValidDays: number;
  /** Veces que Shiro saca un tema por su cuenta, como mucho. */
  topicRaiseMax: number;
  /** Días que deja pasar entre dos veces que saca el mismo tema. */
  topicRaiseGapDays: number;
}

export const NOTE_LIMITS: NoteLimits = {
  textMax: 200,
  openMax: 50,
  dueMaxDays: 730,
  sourceIdsMax: 20,
  topicDropDays: 30,
  dateValidDays: 2,
  topicRaiseMax: 2,
  topicRaiseGapDays: 3,
};

/** Hasta dónde llegó el repaso de los apuntes. */
export interface ReviewMarker {
  /** No se repasa nada anterior a este instante (ISO). */
  since: string;
  /** Última entrada de la memoria ya repasada. */
  afterId?: string;
}

export type NoteRejectionReason = 'invalid' | 'text' | 'due' | 'limit' | 'unknown-note';

export interface NoteApplyResult {
  opened: Note[];
  updated: Note[];
  closed: Note[];
  /** `index` es la posición del cambio en la lista que se pasó. */
  rejected: { index: number; reason: NoteRejectionReason }[];
}

const MARKER_KEY = 'notes_review_marker';
const DEFERRALS_KEY = 'notes_deferrals';
const markerSchema = z.object({ since: z.string(), afterId: z.string().min(1).optional() });
const noteText = z.string().transform((text) => text.replace(/\s+/gu, ' ').trim());
const editableFields = {
  text: noteText.optional(),
  dueOn: z.string().nullable().optional(),
  yearly: z.boolean().optional(),
  importance: z.enum(NOTE_IMPORTANCES).optional(),
  sourceIds: z
    .array(
      z
        .string()
        .min(1)
        .refine((id) => [...id].length <= 100),
    )
    .optional(),
};
const changeSchema = z.discriminatedUnion('op', [
  z.strictObject({
    ...editableFields,
    op: z.literal('open'),
    kind: z.enum(NOTE_KINDS),
    text: noteText,
    dueOn: z.string().optional(),
  }),
  z
    .strictObject({ op: z.literal('update'), id: z.string(), ...editableFields })
    .refine(({ text, dueOn, yearly, importance, sourceIds }) =>
      [text, dueOn, yearly, importance, sourceIds].some((value) => value !== undefined),
    ),
  z.strictObject({ op: z.literal('close'), id: z.string(), state: z.enum(['closed', 'dropped']) }),
]);
type ValidChange = z.output<typeof changeSchema>;
type EditChange = Exclude<ValidChange, { op: 'close' }>;
type DayRange = readonly [first: number, last: number];

interface NoteRow {
  id: string;
  kind: NoteKind;
  text: string;
  state: NoteState;
  due_on: string | null;
  yearly: 0 | 1;
  importance: NoteImportance;
  source_ids: string;
  created_at: string;
  updated_at: string;
  raised_at: string | null;
  raise_count: number;
}

function rowToNote(row: NoteRow): Note {
  const note: Note = {
    id: row.id,
    kind: row.kind,
    text: row.text,
    state: row.state,
    yearly: row.yearly === 1,
    importance: row.importance,
    sourceIds: JSON.parse(row.source_ids) as string[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    raiseCount: row.raise_count,
  };
  if (row.due_on !== null) note.dueOn = row.due_on;
  if (row.raised_at !== null) note.raisedAt = row.raised_at;
  return note;
}

function normalizeMarker(value: unknown): ReviewMarker {
  const parsed = markerSchema.safeParse(value);
  if (!parsed.success) throw new RangeError('el marcador de repaso no es válido');
  const { since, afterId } = parsed.data;
  const marker: ReviewMarker = { since: new Date(since).toISOString() };
  if (afterId !== undefined) marker.afterId = afterId;
  return marker;
}

type NoteFields = [string, string | null, number, NoteImportance, string, string];

function noteFields(note: Note): NoteFields {
  return [
    note.text,
    note.dueOn ?? null,
    Number(note.yearly),
    note.importance,
    JSON.stringify(note.sourceIds),
    note.updatedAt,
  ];
}

export class NoteStore {
  private readonly limits: NoteLimits;
  private readonly selectOpen: Statement<[], NoteRow>;
  private readonly selectById: Statement<[string], NoteRow>;
  private readonly countOpen: Statement<[], { count: number }>;
  private readonly insertNote: Statement<[string, NoteKind, string, ...NoteFields]>;
  private readonly updateNote: Statement<[...NoteFields, string]>;
  private readonly closeNote: Statement<['closed' | 'dropped', string, string]>;
  private readonly expireNote: Statement<['closed' | 'dropped', string]>;
  private readonly raiseNote: Statement<[string, string]>;
  private readonly deleteNote: Statement<[string]>;
  private readonly deleteAllNotes: Statement<[]>;
  private readonly deleteNotesSince: Statement<[string, string]>;
  private readonly selectMessageById: Statement<[string]>;
  private readonly selectMeta: Statement<[string], { value: string }>;
  private readonly upsertMeta: Statement<[string, string]>;
  private readonly deleteMeta: Statement<[string]>;

  /** `db` es la conexión de `LocalMemory`, con el esquema ya migrado. */
  constructor(
    private readonly db: DatabaseInstance,
    {
      textMax = NOTE_LIMITS.textMax,
      openMax = NOTE_LIMITS.openMax,
      dueMaxDays = NOTE_LIMITS.dueMaxDays,
      sourceIdsMax = NOTE_LIMITS.sourceIdsMax,
      topicDropDays = NOTE_LIMITS.topicDropDays,
      dateValidDays = NOTE_LIMITS.dateValidDays,
      topicRaiseMax = NOTE_LIMITS.topicRaiseMax,
      topicRaiseGapDays = NOTE_LIMITS.topicRaiseGapDays,
    }: Partial<NoteLimits> = {},
  ) {
    this.limits = {
      textMax,
      openMax,
      dueMaxDays,
      sourceIdsMax,
      topicDropDays,
      dateValidDays,
      topicRaiseMax,
      topicRaiseGapDays,
    };
    this.selectOpen = db.prepare(
      "SELECT * FROM notes WHERE state = 'open' ORDER BY created_at, rowid",
    );
    this.selectById = db.prepare('SELECT * FROM notes WHERE id = ?');
    this.countOpen = db.prepare("SELECT COUNT(*) AS count FROM notes WHERE state = 'open'");
    this.insertNote = db.prepare(`
      INSERT INTO notes (id, kind, created_at, text, due_on, yearly, importance, source_ids, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.updateNote = db.prepare(`
      UPDATE notes SET text = ?, due_on = ?, yearly = ?, importance = ?, source_ids = ?,
        updated_at = ? WHERE id = ?
    `);
    this.closeNote = db.prepare('UPDATE notes SET state = ?, updated_at = ? WHERE id = ?');
    this.expireNote = db.prepare('UPDATE notes SET state = ? WHERE id = ?');
    this.raiseNote = db.prepare(
      "UPDATE notes SET raised_at = ?, raise_count = raise_count + 1 WHERE id = ? AND state = 'open'",
    );
    this.deleteNote = db.prepare('DELETE FROM notes WHERE id = ?');
    this.deleteAllNotes = db.prepare('DELETE FROM notes');
    this.deleteNotesSince = db.prepare(
      'DELETE FROM notes WHERE created_at >= ? OR updated_at >= ?',
    );
    this.selectMessageById = db.prepare('SELECT 1 FROM messages WHERE id = ?');
    this.selectMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
    this.upsertMeta = db.prepare(`
      INSERT INTO meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    this.deleteMeta = db.prepare('DELETE FROM meta WHERE key = ?');
  }

  /** Los apuntes abiertos, del más antiguo al más reciente. */
  open(): Note[] {
    return this.selectOpen.all().map(rowToNote);
  }

  get(id: string): Note | undefined {
    const row = this.selectById.get(id);
    return row === undefined ? undefined : rowToNote(row);
  }

  apply(
    changes: readonly unknown[],
    { today, now = new Date(), marker }: { today: string; now?: Date; marker?: ReviewMarker },
  ): NoteApplyResult {
    if (!isNoteDay(today)) throw new RangeError('NoteStore.apply: «today» no es un día AAAA-MM-DD');
    const timestamp = now.toISOString();
    const range: DayRange = [
      Date.parse(addDays(today, -this.limits.dateValidDays)),
      Date.parse(addDays(today, this.limits.dueMaxDays)),
    ];
    return this.db
      .transaction(() => {
        const result: NoteApplyResult = { opened: [], updated: [], closed: [], rejected: [] };
        for (const [index, raw] of changes.entries()) {
          const parsed = changeSchema.safeParse(raw);
          const reason = parsed.success
            ? this.applyChange(parsed.data, timestamp, range, result)
            : 'invalid';
          if (reason !== undefined) result.rejected.push({ index, reason });
        }
        if (marker !== undefined) this.setReviewMarker(marker);
        return result;
      })
      .immediate();
  }

  /** Cierra o descarta los apuntes abiertos a los que se les pasó el plazo. Devuelve los que cambió. */
  sweep({ today }: { today: string }): { closed: Note[]; dropped: Note[] } {
    if (!isNoteDay(today)) throw new RangeError('NoteStore.sweep: «today» no es un día AAAA-MM-DD');
    const todayTime = Date.parse(today);
    return this.db
      .transaction(() => {
        const closed: Note[] = [];
        const dropped: Note[] = [];
        for (const note of this.open()) {
          if (note.kind === 'date') {
            if (note.yearly || note.dueOn === undefined) continue;
            const expiresOn = addDays(note.dueOn, this.limits.dateValidDays + 1);
            if (todayTime < Date.parse(expiresOn)) continue;
            this.expireNote.run('closed', note.id);
            closed.push({ ...note, state: 'closed' });
          } else {
            const updatedOn = localDay(new Date(note.updatedAt));
            const base =
              note.dueOn !== undefined && note.dueOn > updatedOn ? note.dueOn : updatedOn;
            const stale = todayTime >= Date.parse(addDays(base, this.limits.topicDropDays));
            if (!stale && !this.ignored(note, todayTime)) continue;
            this.expireNote.run('dropped', note.id);
            dropped.push({ ...note, state: 'dropped' });
          }
        }
        return { closed, dropped };
      })
      .immediate();
  }

  /**
   * Shiro acaba de sacar ese apunte por su cuenta (ADR 0037 §5). No cuenta
   * como cambio: `updatedAt` no se mueve. Devuelve si estaba abierto.
   */
  markRaised(id: string, now: Date): boolean {
    return this.raiseNote.run(now.toISOString(), id).changes > 0;
  }

  /** Los apuntes aplazados: su id y el primer día en que vuelven a mirarse. */
  deferrals(): Record<string, string> {
    try {
      const row = this.selectMeta.get(DEFERRALS_KEY);
      const stored: unknown = row === undefined ? undefined : JSON.parse(row.value);
      if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {};
      return Object.fromEntries(
        Object.entries(stored).filter((entry): entry is [string, string] => isNoteDay(entry[1])),
      );
    } catch {
      return {};
    }
  }

  /**
   * No sacar ese apunte antes del día `until`. De paso olvida los plazos que
   * ya vencieron y los de apuntes que no siguen abiertos; si el apunte no está
   * abierto, no lo aplaza.
   */
  defer(id: string, until: string, today: string): void {
    if (!isNoteDay(until) || !isNoteDay(today)) {
      throw new RangeError('NoteStore.defer: los días van como AAAA-MM-DD');
    }
    this.db
      .transaction(() => {
        const open = new Set(this.open().map((note) => note.id));
        const kept = Object.entries({ ...this.deferrals(), [id]: until }).filter(
          ([noteId, day]) => open.has(noteId) && day > today,
        );
        this.upsertMeta.run(DEFERRALS_KEY, JSON.stringify(Object.fromEntries(kept)));
      })
      .immediate();
  }

  /** Borra todos los apuntes. Devuelve cuántos. */
  clearAll(now: Date): number {
    const { changes } = this.deleteAllNotes.run();
    this.deleteMeta.run(DEFERRALS_KEY);
    if (this.reviewMarker() !== undefined) this.setReviewMarker({ since: now.toISOString() });
    return changes;
  }

  /** Borra los apuntes creados o cambiados desde ese instante, incluido. Devuelve cuántos. */
  clearSince(since: string, now: Date): number {
    const { changes } = this.deleteNotesSince.run(since, since);
    const afterId = this.reviewMarker()?.afterId;
    if (afterId !== undefined && this.selectMessageById.get(afterId) === undefined) {
      this.setReviewMarker({ since: now.toISOString() });
    }
    return changes;
  }

  /** Borra la fila y devuelve si existía. */
  delete(id: string): boolean {
    return this.deleteNote.run(id).changes > 0;
  }

  reviewMarker(): ReviewMarker | undefined {
    try {
      const row = this.selectMeta.get(MARKER_KEY);
      return row === undefined ? undefined : normalizeMarker(JSON.parse(row.value));
    } catch {
      return undefined;
    }
  }

  setReviewMarker(marker: ReviewMarker): void {
    this.upsertMeta.run(MARKER_KEY, JSON.stringify(normalizeMarker(marker)));
  }

  /**
   * Shiro sacó el tema todas las veces que podía y nadie lo recogió: no
   * cambió desde la última, y ya pasó el plazo en que lo habría vuelto a sacar.
   */
  private ignored(note: Note, todayTime: number): boolean {
    if (note.raisedAt === undefined || note.raiseCount < this.limits.topicRaiseMax) return false;
    if (note.updatedAt > note.raisedAt) return false;
    const raisedOn = localDay(new Date(note.raisedAt));
    return todayTime >= Date.parse(addDays(raisedOn, this.limits.topicRaiseGapDays));
  }

  private applyChange(
    change: ValidChange,
    timestamp: string,
    range: DayRange,
    result: NoteApplyResult,
  ): NoteRejectionReason | undefined {
    if (change.op === 'open') {
      const reason = this.validateFields(change, change.kind, range);
      if (reason !== undefined) return reason;
      if ((this.countOpen.get()?.count ?? 0) >= this.limits.openMax) return 'limit';
      const note: Note = {
        id: randomUUID(),
        kind: change.kind,
        text: change.text,
        state: 'open',
        yearly: change.yearly ?? false,
        importance: change.importance ?? 'normal',
        sourceIds: [...new Set(change.sourceIds)].slice(0, this.limits.sourceIdsMax),
        createdAt: timestamp,
        updatedAt: timestamp,
        raiseCount: 0,
      };
      if (change.dueOn !== undefined) note.dueOn = change.dueOn;
      this.insertNote.run(note.id, note.kind, note.createdAt, ...noteFields(note));
      result.opened.push(note);
      return undefined;
    }

    const note = this.get(change.id);
    if (note?.state !== 'open') return 'unknown-note';

    if (change.op === 'close') {
      this.closeNote.run(change.state, timestamp, change.id);
      result.closed.push({ ...note, state: change.state, updatedAt: timestamp });
      return undefined;
    }

    const reason = this.validateFields(change, note.kind, range);
    if (reason !== undefined) return reason;

    note.text = change.text ?? note.text;
    note.yearly = change.yearly ?? note.yearly;
    note.importance = change.importance ?? note.importance;
    note.sourceIds = [...new Set([...note.sourceIds, ...(change.sourceIds ?? [])])].slice(
      0,
      this.limits.sourceIdsMax,
    );
    if (change.dueOn === null) delete note.dueOn;
    else if (change.dueOn !== undefined) note.dueOn = change.dueOn;
    note.updatedAt = timestamp;
    this.updateNote.run(...noteFields(note), note.id);
    result.updated.push(note);
    return undefined;
  }

  private validateFields(
    { op, text, dueOn, yearly }: EditChange,
    kind: NoteKind,
    [firstDay, lastDay]: DayRange,
  ): NoteRejectionReason | undefined {
    if (text !== undefined && (text === '' || [...text].length > this.limits.textMax))
      return 'text';
    if (kind === 'date' && (dueOn === null || (op === 'open' && dueOn === undefined))) return 'due';
    if (typeof dueOn === 'string') {
      if (!isNoteDay(dueOn)) return 'due';
      const dueDay = Date.parse(dueOn);
      if (dueDay < firstDay || dueDay > lastDay) return 'due';
    }
    if (yearly === true && kind === 'topic') return 'invalid';
    return undefined;
  }
}
