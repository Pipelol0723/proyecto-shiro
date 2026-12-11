/**
 * Directos (ADR 0039): lo que el servidor sabe del canal por el que le llega
 * el chat de un directo.
 */

/**
 * Cómo va un canal:
 *
 * - `idle`: parado. Sin un modo público puesto no se conecta.
 * - `connecting`: conectando, o volviendo a conectar tras un corte.
 * - `connected`: le llega el chat.
 * - `needs-login`: falta el alta de la cuenta de Shiro, o hay que repetirla.
 * - `failing`: no consigue conectar y lo sigue intentando.
 */
export const CHANNEL_STATES = [
  'idle',
  'connecting',
  'connected',
  'needs-login',
  'failing',
] as const;
export type ChannelState = (typeof CHANNEL_STATES)[number];

export interface ChannelStatus {
  state: ChannelState;
  /** Mensajes del chat en el último minuto. Cero si no está conectado. */
  messagesPerMinute: number;
}
