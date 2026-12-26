import type { ToolReport } from '@proyecto-shiro/core';

/** Algo que Shiro hizo con una herramienta, o que no llegó a hacer, y cuándo. */
export interface ToolAction extends ToolReport {
  /** Fecha ISO 8601. */
  timestamp: string;
}

const MAX_ID_LENGTH = 80;
/** Con margen sobre lo que recorta el servidor. */
const MAX_SUBJECT_LENGTH = 200;

/**
 * Comprueba un informe de una acción que llega del bus (`tool:reported`) o con
 * el historial. `undefined` si no se entiende: un servidor anterior guardaba
 * esos turnos sin él, y los de self-dev no lo traen.
 */
export function readToolReport(value: unknown): ToolReport | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { toolId, subject, ok, approved } = value as Record<string, unknown>;
  if (typeof toolId !== 'string' || toolId === '' || toolId.length > MAX_ID_LENGTH)
    return undefined;
  if (typeof ok !== 'boolean') return undefined;
  if (approved !== null && typeof approved !== 'boolean') return undefined;
  return {
    toolId,
    ...(typeof subject === 'string' && subject !== ''
      ? { subject: subject.slice(0, MAX_SUBJECT_LENGTH) }
      : {}),
    ok,
    approved,
  };
}
