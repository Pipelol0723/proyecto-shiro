/**
 * Decide por qué vías de fuera del chat sale un aviso, según su importancia
 * (ADR 0036, nota de SE-2), y se lo pide a los clientes con `notice:raised`:
 * un evento por vía.
 *
 * - Una vía recibe el aviso si está encendida y la importancia llega a su
 *   mínimo. Hoy solo hay una, `desktop`: la notificación del sistema.
 * - Si la vía no quiere el texto (`show_text: false`), el aviso lleva el
 *   texto discreto de quien lo pide, que no dice de qué va.
 * - Con un modo público puesto no sale ninguno: la pantalla puede estar
 *   saliendo en un directo.
 *
 * Quien enseña el aviso es cada cliente, si el dueño activó esa vía en él.
 * Aquí no se sabe si alguno lo hará.
 *
 * No lanza ni espera a nadie: quien lo pide ya dijo el aviso en el chat, y
 * que salga por otra vía es un extra.
 */

import { randomUUID } from 'node:crypto';
import {
  clipNoticeText,
  noticeImportanceReaches,
  type EventMap,
  type IEventBus,
  type Logger,
  type NoticeImportance,
} from '@proyecto-shiro/core';
import type { NoticesSettings } from '@proyecto-shiro/core/node';

export interface NoticeRequest {
  importance: NoticeImportance;
  /** Lo que se dijo en el chat. */
  text: string;
  /** Lo que dice el aviso por una vía que no quiere el texto. */
  discreet: string;
  /** El turno que lo dijo en el chat, si lo hay. */
  turnId?: string;
}

export interface NoticeRouterOptions {
  bus: IEventBus<EventMap>;
  settings: NoticesSettings;
  /** ¿Hay un modo público puesto? Sin ella, nunca. */
  hidden?: () => boolean;
  userId: string;
  logger: Logger;
  /** Solo para tests. Por defecto, un `randomUUID()`. */
  newId?: () => string;
}

export interface NoticeRouter {
  /** Pide el aviso por las vías que le tocan. Se puede pasar suelta: no usa `this`. */
  raise: (request: NoticeRequest) => void;
}

export function createNoticeRouter(options: NoticeRouterOptions): NoticeRouter {
  const { bus, settings, userId, newId = randomUUID } = options;
  const logger = options.logger.child({ module: 'Notices' });

  function ask(notice: EventMap['notice:raised']): void {
    // Dentro de una función asíncrona, un `emit` que lanza y uno que rechaza
    // acaban en el mismo sitio.
    void (async () => {
      try {
        await bus.emit('notice:raised', notice);
      } catch (err) {
        logger.warn('no se pudo pedir el aviso a los clientes', { id: notice.id, err });
      }
    })();
  }

  return {
    raise({ importance, text, discreet, turnId }) {
      let notice: EventMap['notice:raised'];
      try {
        if (options.hidden?.() === true) return;
        const { desktop } = settings;
        if (!desktop.enabled || !noticeImportanceReaches(importance, desktop.min_importance)) {
          return;
        }
        const shown = clipNoticeText(desktop.show_text ? text : discreet);
        if (shown === '') return;
        notice = {
          id: newId(),
          importance,
          channel: 'desktop',
          text: shown,
          ...(turnId !== undefined ? { turnId } : {}),
          userId,
        };
        // El texto no va al registro: es lo que el dueño quiso que se le recordara.
        logger.info('aviso por la notificación del sistema', { id: notice.id, importance, turnId });
      } catch (err) {
        logger.warn('no se pudo decidir por qué vías sale un aviso', { err });
        return;
      }
      ask(notice);
    },
  };
}
