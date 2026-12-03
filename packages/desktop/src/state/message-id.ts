/**
 * Id de un mensaje que envía este cliente (`user:message.messageId`, ADR 0036
 * §11). Solo tiene que ser único en este cliente: el servidor lo devuelve en
 * `turn:accepted` para casar el mensaje con su turno.
 *
 * `crypto.randomUUID` solo existe en un contexto seguro (HTTPS o localhost).
 * Con la app servida por HTTP a otra máquina no está, y sin este respaldo
 * enviar un mensaje lanzaría.
 */

let fallbackCount = 0;

export function newMessageId(): string {
  const source: { randomUUID?: () => string } = globalThis.crypto;
  if (source.randomUUID !== undefined) return source.randomUUID();
  fallbackCount += 1;
  const random = Math.random().toString(36).slice(2, 10);
  return `m-${Date.now().toString(36)}-${fallbackCount.toString(36)}-${random}`;
}
