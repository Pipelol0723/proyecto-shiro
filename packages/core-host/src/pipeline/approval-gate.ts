/**
 * Approval gate (ADR 0022 §4) — coordina la aprobación humana de las tools
 * `confirm`. Cuando el pipeline pide aprobar una acción, emite
 * `tool:requires-approval` al bus y **espera** (Promise) el `tool:approval`
 * del cliente con el mismo `requestId`. Si nadie responde en `timeoutMs`,
 * resuelve `false` (cancelado) para no colgar el turno. También resuelve
 * `false` si la petición se retira (`withdrawOn`): quien la pidió ya no la
 * espera.
 *
 * Se crea **una sola vez** por `wireConversationFlow` (una suscripción al
 * bus, no por turno). `dispose()` la limpia.
 */

import { randomUUID } from 'node:crypto';
import type { EventMap, IEventBus, Logger } from '@proyecto-shiro/core';

export interface ApprovalRequest {
  toolId: string;
  toolName: string;
  argsPreview: string;
  userId: string;
  /** El turno que la pide, si es de un turno: viaja en el evento. */
  turnId?: string;
  /**
   * Si se dispara, la petición se retira: resuelve `false` sin esperar al
   * cliente. Si ya estaba disparada, ni se pregunta. No viaja en el evento.
   */
  withdrawOn?: AbortSignal;
}

export interface ApprovalGate {
  /** Pide aprobación; resuelve `true`/`false` (false por rechazo, timeout o retirada). */
  requestApproval(req: ApprovalRequest): Promise<boolean>;
  /** Limpia la suscripción al bus y cancela las pendientes. */
  dispose(): void;
}

/** Default generoso: 5 min para que el humano decida sin colgar el turno. */
const DEFAULT_TIMEOUT_MS = 300_000;

interface PendingEntry {
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
  /** Deja de escuchar la retirada. */
  release: () => void;
}

export function createApprovalGate(
  bus: IEventBus<EventMap>,
  logger: Logger,
  options: { timeoutMs?: number } = {},
): ApprovalGate {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pending = new Map<string, PendingEntry>();

  /** Saca una petición de las pendientes y la resuelve. `false` si ya no estaba. */
  const settle = (requestId: string, approved: boolean): boolean => {
    const entry = pending.get(requestId);
    if (entry === undefined) return false;
    pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.release();
    entry.resolve(approved);
    return true;
  };

  const unsub = bus.on('tool:approval', (p) => {
    if (!pending.has(p.requestId)) return; // requestId desconocido / ya resuelto
    // El payload viene de un cliente por el bus: el tipo no está garantizado.
    // Solo `true` aprueba; `"false"`, `1` o cualquier otra cosa cancelan.
    const approved: unknown = p.approved;
    if (typeof approved !== 'boolean') {
      logger.warn(`tool:approval con approved no booleano (${typeof approved}) — cancelada`);
    }
    settle(p.requestId, approved === true);
  });

  return {
    requestApproval(req: ApprovalRequest): Promise<boolean> {
      const { withdrawOn } = req;
      // Retirada antes de pedirse: ni se pregunta.
      if (withdrawOn?.aborted === true) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const requestId = randomUUID();
        const timer = setTimeout(() => {
          if (settle(requestId, false)) {
            logger.warn(`aprobación de ${req.toolId} expiró (${String(timeoutMs)}ms) — cancelada`);
          }
        }, timeoutMs);
        const onWithdrawn = (): void => {
          if (settle(requestId, false)) {
            logger.info(`aprobación de ${req.toolId} retirada: ya nadie la espera`);
          }
        };
        withdrawOn?.addEventListener('abort', onWithdrawn, { once: true });
        const release = (): void => {
          withdrawOn?.removeEventListener('abort', onWithdrawn);
        };
        pending.set(requestId, { resolve, timer, release });
        void bus.emit('tool:requires-approval', {
          requestId,
          toolId: req.toolId,
          toolName: req.toolName,
          argsPreview: req.argsPreview,
          ...(req.turnId !== undefined ? { turnId: req.turnId } : {}),
          userId: req.userId,
        });
      });
    },
    dispose(): void {
      unsub();
      for (const requestId of [...pending.keys()]) settle(requestId, false);
    },
  };
}
