import {
  addDays,
  localDay,
  type Logger,
  type Note,
  type SpontaneousKind,
} from '@proyecto-shiro/core';
import type { NoteStore } from '@proyecto-shiro/core/node';
import { isDue, pickDueNote, type DueSituation } from './due-notes.js';

export interface NoteRaiserOptions {
  /** Los apuntes abiertos, ya pasada la caducidad (`NotesWiring.current`). */
  current: () => readonly Note[];
  store: Pick<NoteStore, 'markRaised' | 'deferrals' | 'defer'>;
  logger: Logger;
  /** Para los tests. Sin ella, `() => new Date()`. */
  now?: () => Date;
}

export interface NoteRaiser {
  /** El apunte que toca sacar ahora entre los tipos que deja el regulador. */
  pick(kinds: ReadonlySet<SpontaneousKind>): Note | undefined;
  /**
   * El mismo apunte tal como está ahora, si sigue abierto y le sigue tocando;
   * `undefined` si no. Para después de una espera (el juicio), en la que el
   * repaso pudo corregirlo o cerrarlo, o el dueño borrarlo.
   */
  refresh(note: Note, kinds: ReadonlySet<SpontaneousKind>): Note | undefined;
  /** El juicio dijo que no: ese apunte no se mira hasta mañana. */
  defer(note: Note): void;
  /** El turno entregó su texto: el apunte queda sacado una vez más. */
  markRaised(note: Note): void;
}

export function createNoteRaiser(options: NoteRaiserOptions): NoteRaiser {
  const { current, store, now = () => new Date() } = options;
  const logger = options.logger.child({ module: 'NoteRaiser' });

  function situation(kinds: ReadonlySet<SpontaneousKind>): DueSituation {
    return { now: now(), kinds, deferrals: store.deferrals() };
  }

  /** En el log van el id y el error del almacén; nunca el texto del apunte. */
  function warn(message: string, err: unknown, id?: string): void {
    logger.warn(message, id === undefined ? { err } : { id, err });
  }

  return {
    pick(kinds) {
      try {
        return pickDueNote(current(), situation(kinds));
      } catch (err) {
        warn('no se pudo elegir un apunte', err);
        return undefined;
      }
    },
    refresh(note, kinds) {
      try {
        const latest = current().find(({ id }) => id === note.id);
        return latest !== undefined && isDue(latest, situation(kinds)) ? latest : undefined;
      } catch (err) {
        warn('no se pudo volver a comprobar el apunte', err, note.id);
        return undefined;
      }
    },
    defer(note) {
      try {
        const today = localDay(now());
        store.defer(note.id, addDays(today, 1), today);
      } catch (err) {
        warn('no se pudo aplazar el apunte', err, note.id);
      }
    },
    markRaised(note) {
      try {
        store.markRaised(note.id, now());
      } catch (err) {
        warn('no se pudo marcar el apunte como sacado', err, note.id);
      }
    },
  };
}
