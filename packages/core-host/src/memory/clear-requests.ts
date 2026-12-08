/**
 * clear-requests — atiende la petición del dueño de borrar memoria (P-11b).
 *
 * Son dos pasos, para que un solo mensaje por el bus no pueda borrar nada:
 *
 * 1. `memory:clear-preview` — no borra. El servidor fija el periodo con su
 *    reloj, cuenta los turnos que entran y contesta `memory:clear-previewed`
 *    con el recuento y una ficha que caduca.
 * 2. `memory:clear` con esa ficha — borra desde el instante que fijó el
 *    recuento y contesta `memory:cleared`. Sin la ficha del último recuento, o
 *    con ella caducada o ya usada, contesta `memory:clear-rejected` y no toca
 *    nada.
 *
 * Con el mismo alcance se borran también los recordatorios creados en ese
 * periodo (ADR 0036), antes que los turnos.
 *
 * El periodo tiene principio pero no final: lo que se diga entre el recuento y
 * la confirmación (dos minutos como mucho) también se borra. Por eso
 * `memory:cleared` lleva los turnos borrados de verdad, que pueden ser más que
 * los del recuento.
 *
 * Contesta en cuanto se ha borrado en local. Letta se pone al día por detrás
 * (se vacía y se vuelve a llenar): puede tardar, y `memory:cleared` dice si
 * sigue pendiente.
 *
 * Con un almacén público (ADR 0037 §9), el recuento y el borrado alcanzan a
 * los dos, primero el privado. Si el público falla con el privado ya vacío,
 * se anuncia lo borrado con `incomplete`: pedirlo otra vez borra lo que
 * quede. Con un modo público puesto no se da el recuento ni se borra nada.
 *
 * Solo hay una ficha viva: pedir otro recuento invalida la anterior. El bus
 * no distingue clientes (ADR 0027, sin token todavía), así que cualquiera que
 * esté conectado puede pedirlo: es la misma frontera que el resto del bus.
 * Ver la nota 2026-11-28 del ADR 0017.
 */

import { randomUUID } from 'node:crypto';
import {
  isMemoryClearScope,
  type EventMap,
  type IEventBus,
  type Logger,
  type MemoryClearScope,
} from '@proyecto-shiro/core';
import type { ReminderStore } from '@proyecto-shiro/core/node';

/** Lo que este módulo necesita de la memoria (lo cumple `MemoryManager`). */
export interface ClearableMemory {
  countSince(since?: string): number;
  /** Borra en local antes de volver; `applied` acaba cuando Letta está al día. */
  clearLocal(options?: { since?: string }): { deleted: number; applied: Promise<void> };
  clearPending(): boolean;
}

export interface MemoryClearOptions {
  bus: IEventBus<EventMap>;
  memory: ClearableMemory;
  /** El almacén público, si lo hay: se cuenta y se vacía con el mismo alcance. */
  publicMemory?: ClearableMemory;
  /** ¿Hay un modo público puesto? Con él no se cuenta ni se borra. Sin ella, nunca. */
  publicMode?: () => boolean;
  /** El almacén de recordatorios, si lo hay: se vacía con el mismo alcance. */
  reminders?: Pick<ReminderStore, 'clear'>;
  /** Se espera antes de borrar: corta lo que esté leyendo la memoria (el repaso de los apuntes). */
  beforeClear?: () => Promise<void>;
  logger: Logger;
  /** Usuario con el que el servidor firma sus eventos de memoria. */
  userId: string;
  /** Reloj. Solo se cambia en tests. */
  now?: () => Date;
  /** Generador de fichas. Solo se cambia en tests. */
  newToken?: () => string;
  /** Cuánto vale una ficha, en ms. */
  ttlMs?: number;
}

/** Lo que tarda en caducar una ficha: tiempo de sobra para leer el aviso y confirmar. */
export const MEMORY_CLEAR_TOKEN_TTL_MS = 2 * 60 * 1000;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Desde qué instante borra cada alcance, como fecha ISO; `undefined` es todo.
 * «Hoy» empieza a medianoche en la hora local de `now`.
 */
export function memoryClearSince(scope: MemoryClearScope, now: Date): string | undefined {
  if (scope === 'all') return undefined;
  if (scope === 'week') return new Date(now.getTime() - WEEK_MS).toISOString();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

interface PendingRequest {
  token: string;
  scope: MemoryClearScope;
  since: string | undefined;
  expiresAt: number;
}

/**
 * Un campo de lo que llega por el bus. Viene de fuera (ADR 0027): el tipo no
 * garantiza nada, y puede no ser ni un objeto.
 */
function field(payload: unknown, name: string): unknown {
  return typeof payload === 'object' && payload !== null
    ? (payload as Record<string, unknown>)[name]
    : undefined;
}

/** Engancha los dos pasos al bus. Devuelve cómo soltarlos. */
export function wireMemoryClear(options: MemoryClearOptions): () => void {
  const { bus, memory, publicMemory, reminders, logger, userId } = options;
  const publicMode = options.publicMode ?? ((): boolean => false);
  const now = options.now ?? ((): Date => new Date());
  const newToken = options.newToken ?? randomUUID;
  const ttlMs = options.ttlMs ?? MEMORY_CLEAR_TOKEN_TTL_MS;

  let pending: PendingRequest | undefined;

  const offPreview = bus.on('memory:clear-preview', async (p) => {
    const scope = field(p, 'scope');
    if (!isMemoryClearScope(scope)) {
      logger.warn(`memory:clear-preview con un alcance que no existe: ${String(scope)}`);
      return;
    }
    if (publicMode()) {
      // Ni el recuento: diría delante de todos cuánta memoria privada hay.
      pending = undefined;
      await bus.emit('memory:clear-rejected', { reason: 'public-mode', userId });
      return;
    }
    const at = now();
    const since = memoryClearSince(scope, at);
    const expiresAt = at.getTime() + ttlMs;
    pending = { token: newToken(), scope, since, expiresAt };
    const publicCount = publicMemory?.countSince(since);
    await bus.emit('memory:clear-previewed', {
      scope,
      count: memory.countSince(since) + (publicCount ?? 0),
      ...(publicCount === undefined ? {} : { publicCount }),
      ...(since === undefined ? {} : { since }),
      token: pending.token,
      expiresAt: new Date(expiresAt).toISOString(),
      userId,
    });
  });

  const offClear = bus.on('memory:clear', async (p) => {
    const request = pending;
    // La ficha puede no ser ni un texto. Y sin recuento pendiente no hay nada
    // con lo que compararla: se dice por separado, que `undefined !== undefined`
    // es falso.
    const token = field(p, 'token');
    if (request === undefined || typeof token !== 'string' || token !== request.token) {
      await bus.emit('memory:clear-rejected', { reason: 'unknown-token', userId });
      return;
    }
    // La ficha vale una vez, se borre o no.
    pending = undefined;
    if (now().getTime() > request.expiresAt) {
      await bus.emit('memory:clear-rejected', { reason: 'expired', userId });
      return;
    }
    if (publicMode()) {
      await bus.emit('memory:clear-rejected', { reason: 'public-mode', userId });
      return;
    }
    const { scope, since } = request;
    if (options.beforeClear !== undefined) {
      try {
        await options.beforeClear();
      } catch {
        logger.warn('no se pudo cortar el repaso antes de borrar la memoria');
      }
      // Mientras se cortaba el repaso pudo ponerse un modo público.
      if (publicMode()) {
        await bus.emit('memory:clear-rejected', { reason: 'public-mode', userId });
        return;
      }
    }
    try {
      // Los recordatorios van primero: si no se pueden borrar, la memoria
      // tampoco se toca y el dueño recibe `failed`. Al revés quedarían
      // recordatorios de una memoria que ya no existe.
      const clearedReminders = reminders?.clear(
        since === undefined ? undefined : Date.parse(since),
      );
      // `applied` no rechaza: lo que falle en Letta queda anotado y lo
      // reintenta el drainer.
      const period = since === undefined ? {} : { since };
      const { deleted: privateDeleted, applied } = memory.clearLocal(period);
      void applied;
      let publicDeleted: number | undefined;
      let incomplete = false;
      if (publicMemory !== undefined) {
        try {
          const cleared = publicMemory.clearLocal(period);
          void cleared.applied;
          publicDeleted = cleared.deleted;
        } catch (err) {
          // Lo privado ya está borrado: se dice lo que se borró y que falta.
          logger.error('no se pudo borrar el almacén público de la memoria', { err });
          publicDeleted = 0;
          incomplete = true;
        }
      }
      const deleted = privateDeleted + (publicDeleted ?? 0);
      const alsoReminders =
        clearedReminders === undefined ? '' : ` y ${String(clearedReminders)} recordatorios`;
      logger.info(
        `el dueño borró ${String(deleted)} turnos de la memoria${alsoReminders} (${since === undefined ? 'todo' : `desde ${since}`})`,
      );
      await bus.emit('memory:cleared', {
        scope,
        deleted,
        ...(publicDeleted === undefined ? {} : { publicDeleted }),
        ...(incomplete ? { incomplete } : {}),
        ...(since === undefined ? {} : { since }),
        lettaPending: memory.clearPending() || (publicMemory?.clearPending() ?? false),
        userId,
      });
    } catch (err) {
      logger.error('no se pudo borrar la memoria', { err });
      await bus.emit('memory:clear-rejected', { reason: 'failed', userId });
    }
  });

  return () => {
    offPreview();
    offClear();
  };
}
