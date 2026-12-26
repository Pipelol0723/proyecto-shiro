/**
 * Lo que se cuenta fuera del servidor de una acción de Shiro (ADR 0022, nota
 * del 2026-12-25): qué herramienta, sobre qué y cómo acabó.
 *
 * Los argumentos enteros y la salida se quedan aquí: pueden llevar el
 * contenido de un archivo. Con esto el cliente enseña una fila en el hilo.
 */

import type { ToolReport, ToolTurnMetadata } from '@proyecto-shiro/core';

/** Los argumentos que dicen sobre qué fue la acción, por orden. */
const SUBJECT_KEYS = ['path', 'command', 'title', 'text', 'topic'] as const;

/** Lo largo se recorta: es una línea en el hilo. */
const MAX_SUBJECT_LENGTH = 120;

/**
 * El informe de un turno `tool` guardado. `undefined` si la metadata no es de
 * una herramienta: una sesión de self-dev, o una forma que no conoce.
 */
export function toToolReport(metadata: unknown): ToolReport | undefined {
  if (!isToolTurn(metadata)) return undefined;
  const { toolId, args, result, approved } = metadata;
  const subject = subjectOf(args);
  return {
    toolId,
    ...(subject !== undefined ? { subject } : {}),
    ok: result.ok,
    approved,
  };
}

/** La memoria guarda turnos de versiones anteriores: se mira la forma. */
function isToolTurn(value: unknown): value is ToolTurnMetadata {
  if (!isRecord(value) || value.kind !== 'tool' || typeof value.toolId !== 'string') return false;
  const { result, approved } = value;
  return (
    isRecord(result) &&
    typeof result.ok === 'boolean' &&
    (approved === null || typeof approved === 'boolean')
  );
}

function subjectOf(args: unknown): string | undefined {
  if (!isRecord(args)) return undefined;
  for (const key of SUBJECT_KEYS) {
    const value = args[key];
    if (typeof value !== 'string') continue;
    const rest: unknown[] = key === 'command' && Array.isArray(args.args) ? args.args : [];
    const line = [value, ...rest].map(String).join(' ').replace(/\s+/g, ' ').trim();
    if (line === '') continue;
    return line.length > MAX_SUBJECT_LENGTH ? `${line.slice(0, MAX_SUBJECT_LENGTH)}…` : line;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
