import { useEffect, useState } from 'react';
import { isNoteDay, localDay, noteDay, type EventMap, type IEventBus } from '@proyecto-shiro/core';
import type { CompanionState } from '../../state/companion-reducer';
import { LOCAL_USER_ID } from '../../state/local-user';
import styles from './SystemScreen.module.css';

const dayFormat = new Intl.DateTimeFormat('es-ES', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

const yearlyFormat = new Intl.DateTimeFormat('es-ES', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
});

export interface NotesSectionProps {
  bus: IEventBus<EventMap>;
  connected: boolean;
  notes: CompanionState['notes'];
  /** Con un modo público puesto el servidor no manda los apuntes (ADR 0037 §10). */
  hidden?: boolean;
  /** Por defecto, `() => new Date()`. Para los tests. */
  now?: () => Date;
}

export function NotesSection({
  bus,
  connected,
  notes,
  hidden = false,
  now = () => new Date(),
}: NotesSectionProps): JSX.Element {
  const [deleting, setDeleting] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setDeleting(new Set());
  }, [notes]);

  const today = localDay(now());
  const dates = [];
  const topics = [];
  for (const note of notes ?? []) {
    const dueOn = isNoteDay(note.dueOn) ? note.dueOn : undefined;
    const date = dueOn === undefined ? undefined : new Date(`${dueOn}T00:00:00.000Z`);

    if (note.kind === 'date') {
      const day = dueOn === undefined ? '' : noteDay(dueOn, note.yearly, today);
      let label = 'Fecha';
      if (date !== undefined) {
        label = note.yearly
          ? `Fecha · ${yearlyFormat.format(date)}, cada año`
          : `Fecha · ${dayFormat.format(date)}`;
      }
      dates.push({ note, day, label });
    } else {
      const label =
        date !== undefined && dueOn !== undefined && dueOn > today
          ? `Tema · no antes del ${dayFormat.format(date)}`
          : 'Tema';
      const updatedAt = typeof note.updatedAt === 'string' ? note.updatedAt : '';
      topics.push({ note, updatedAt, label });
    }
  }
  dates.sort((a, b) => {
    if (a.day === b.day) return 0;
    if (a.day === '') return 1;
    if (b.day === '') return -1;
    return a.day.localeCompare(b.day);
  });
  topics.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const rows = [...dates, ...topics];

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Apuntes</h2>
      <p className={styles.notice}>
        Lo que Shiro tiene apuntado para recordar o retomar contigo. Borrar un apunte no borra la
        conversación de la que salió.
      </p>
      {connected && notes === null && (
        <p className={styles.degraded} role="status">
          Esperando al core-host…
        </p>
      )}
      {hidden && (
        <p className={styles.notice}>
          Con un modo público puesto los apuntes no se enseñan. Siguen guardados y vuelven al
          quitarlo.
        </p>
      )}
      {!hidden && notes?.length === 0 && <p className={styles.notice}>No hay apuntes abiertos.</p>}
      {/* La lista vacía del servidor llega después del anuncio del ámbito: no se espera a ella. */}
      {!hidden && rows.length > 0 && (
        <ul className={styles.notesList}>
          {rows.map(({ note, label }) => {
            const pending = deleting.has(note.id);
            return (
              <li key={note.id} className={styles.noteRow}>
                <div className={styles.noteText}>
                  {note.text}
                  <span className={styles.noteKind}>{label}</span>
                </div>
                <button
                  type="button"
                  className={styles.memoryButton}
                  aria-label={`Borrar el apunte: ${note.text}`}
                  disabled={!connected || pending}
                  onClick={() => {
                    setDeleting((previous) => new Set(previous).add(note.id));
                    void bus.emit('notes:delete', { id: note.id, userId: LOCAL_USER_ID });
                  }}
                >
                  {pending ? 'Borrando…' : 'Borrar'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
