/**
 * Motivo por el que un LLM no pudo responder, en una lista cerrada.
 *
 * Viaja en `llm:failed` para que el cliente explique el fallo sin recibir el
 * texto del error, que puede traer URLs o trozos de la petición. Ver la nota
 * del 2026-11-14 en ADR 0016.
 */
export const TURN_FAILURE_REASONS = [
  /** No hay clave configurada. */
  'missing-key',
  /** El servicio rechazó la clave (401 o 403). */
  'auth',
  /** Límite de uso (429) o saldo agotado. */
  'quota',
  /** No se pudo llegar al servicio, o falla: red o 5xx. */
  'unavailable',
  /**
   * El servicio aceptó la petición y no contestó a tiempo. En el modelo local
   * suele ser que lo está cargando.
   */
  'timeout',
  /** El servicio no tiene el modelo pedido (404). */
  'model-missing',
  /**
   * El modelo contestó, pero sin texto: una respuesta vacía, o cortada por el
   * tope de tokens antes de llegar a él.
   */
  'empty',
  'unknown',
] as const;

export type TurnFailureReason = (typeof TURN_FAILURE_REASONS)[number];

/** `true` si el valor es uno de los motivos de la lista cerrada. */
export function isTurnFailureReason(value: unknown): value is TurnFailureReason {
  return typeof value === 'string' && (TURN_FAILURE_REASONS as readonly string[]).includes(value);
}

const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/** El servicio aceptó la conexión y no dio respuesta a tiempo. */
const TIMEOUT_CODES = new Set(['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']);

/** Una petición que cortó el temporizador de quien la hizo. */
const TIMEOUT_NAMES = new Set(['AbortError', 'TimeoutError']);

/** Niveles de `cause` que se recorren; los mismos casos que cubre el logger, con margen. */
const MAX_CAUSE_DEPTH = 5;

/**
 * Clasifica un fallo recorriendo su cadena `cause`: gana el primer nivel con
 * una pista reconocible. Los módulos LLM envuelven el error real en uno
 * genérico, así que el motivo suele estar uno o dos niveles más abajo.
 *
 * Pistas, por orden: la etiqueta `failureReason` que pone el propio módulo
 * cuando su SDK no deja otra (falta de clave, tiempo límite, saldo agotado),
 * el `status` HTTP, el `code` de red y el `name` de una petición abortada.
 */
export function classifyTurnFailure(err: unknown): TurnFailureReason {
  const seen = new Set<unknown>();
  let current = err;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== 'object' || current === null || seen.has(current)) break;
    seen.add(current);
    const level = current as FailureLevel & { cause?: unknown };
    const reason = classifyLevel(level);
    if (reason !== undefined) return reason;
    current = level.cause;
  }
  return 'unknown';
}

interface FailureLevel {
  failureReason?: unknown;
  code?: unknown;
  status?: unknown;
  name?: unknown;
}

function classifyLevel(level: FailureLevel): TurnFailureReason | undefined {
  if (isTurnFailureReason(level.failureReason)) return level.failureReason;
  if (typeof level.status === 'number') {
    if (level.status === 401 || level.status === 403) return 'auth';
    if (level.status === 429) return 'quota';
    if (level.status === 404) return 'model-missing';
    if (level.status >= 500) return 'unavailable';
  }
  if (typeof level.code === 'string') {
    if (UNAVAILABLE_CODES.has(level.code)) return 'unavailable';
    if (TIMEOUT_CODES.has(level.code)) return 'timeout';
  }
  if (typeof level.name === 'string' && TIMEOUT_NAMES.has(level.name)) return 'timeout';
  return undefined;
}
