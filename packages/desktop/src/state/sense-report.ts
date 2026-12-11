import {
  SENSE_STATUSES,
  type SenseFactValue,
  type SenseFacts,
  type SenseStatus,
} from '@proyecto-shiro/core';

/** Lo último que el servidor anunció de un sentido encendido (`sense:changed`, ADR 0038 §10). */
export interface SenseReport {
  id: string;
  status: SenseStatus;
  /** Faltan si el sentido no tiene datos o si hay un modo público puesto. */
  facts?: SenseFacts;
}

/** Cuántos sentidos guarda la app: el evento llega de un bus sin token. */
export const MAX_SENSES = 32;

const MAX_ID_LENGTH = 40;
const MAX_FACTS = 32;
const MAX_TEXT_LENGTH = 80;

function isSenseStatus(value: unknown): value is SenseStatus {
  return SENSE_STATUSES.some((status) => status === value);
}

function readFacts(value: unknown): SenseFacts | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length > MAX_FACTS) return undefined;

  const facts = new Map<string, SenseFactValue>();
  for (const [name, fact] of entries) {
    const fits =
      typeof fact === 'boolean' ||
      (typeof fact === 'number' && Math.abs(fact) <= Number.MAX_SAFE_INTEGER) ||
      (typeof fact === 'string' && fact.length <= MAX_TEXT_LENGTH);
    if (!fits || name.length > MAX_ID_LENGTH) return undefined;
    facts.set(name, fact);
  }
  return Object.fromEntries(facts);
}

/**
 * Comprueba un `sense:changed` que llega del bus. `undefined` si no se
 * entiende. Unos datos que no valen se descartan y queda el estado.
 */
export function readSenseReport(value: unknown): SenseReport | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { id, status, facts } = value as Record<string, unknown>;
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH) return undefined;
  if (!isSenseStatus(status)) return undefined;

  // Solo hay datos con el sentido en `ok`.
  const read = status === 'ok' && facts !== undefined ? readFacts(facts) : undefined;
  return read === undefined ? { id, status } : { id, status, facts: read };
}

/** Si el sentido de OBS dice ahora mismo que el dueño está emitiendo. */
export function obsIsStreaming(senses: readonly SenseReport[]): boolean {
  return senses.some(
    ({ id, status, facts }) => id === 'obs' && status === 'ok' && facts?.streaming === true,
  );
}
