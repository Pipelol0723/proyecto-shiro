import {
  localDay,
  type EventMap,
  type IEventBus,
  type Logger,
  type Note,
} from '@proyecto-shiro/core';
import type { NoteStore } from '@proyecto-shiro/core/node';

export interface WireNotesOptions {
  bus: IEventBus<EventMap>;
  notes: NoteStore;
  /** Por defecto, `() => new Date()`. */
  now?: () => Date;
  userId: string;
  logger: Logger;
}

export interface NotesWiring {
  /** Los apuntes abiertos, después de pasar la caducidad. No lanza: si falla, `[]`. */
  current(): Note[];
  /** Emite `notes:reported`. No lanza. */
  announce(): Promise<void>;
  dispose(): void;
}

export function wireNotes(options: WireNotesOptions): NotesWiring {
  const { bus, notes, now = () => new Date(), userId } = options;
  const logger = options.logger.child({ module: 'Notes' });

  const current = (): Note[] => {
    try {
      notes.sweep({ today: localDay(now()) });
      return notes.open();
    } catch (err) {
      logger.warn('no se pudieron leer los apuntes abiertos', { err });
      return [];
    }
  };

  const announce = async (): Promise<void> => {
    try {
      await bus.emit('notes:reported', { notes: current(), userId });
    } catch (err) {
      logger.warn('no se pudieron anunciar los apuntes', { err });
    }
  };

  const unsubscribeDelete = bus.on('notes:delete', async (payload) => {
    const id: unknown = payload?.id;
    if (typeof id !== 'string' || id.length < 1 || id.length > 100) {
      logger.warn('se ignora un notes:delete con un identificador inválido');
      return;
    }

    try {
      notes.delete(id);
    } catch (err) {
      logger.warn('no se pudo borrar el apunte', { err });
    }
    await announce();
  });
  const unsubscribeClear = bus.on('memory:cleared', announce);

  return {
    current,
    announce,
    dispose() {
      unsubscribeDelete();
      unsubscribeClear();
    },
  };
}
