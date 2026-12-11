/**
 * Lo que llega por un WebSocket, como texto. `ws` lo entrega como `Buffer`,
 * `ArrayBuffer` o una lista de `Buffer`; se lee siempre como UTF-8.
 */
import type { RawData } from 'ws';

export function rawDataToText(data: RawData): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}
