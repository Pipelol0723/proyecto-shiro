import { CHANNEL_STATES, type ChannelState } from '@proyecto-shiro/core';

/** Lo último que el servidor anunció de los directos (`live:changed`, ADR 0039 §12). */
export interface LiveReport {
  /** `false`: la faceta está apagada en la configuración. */
  enabled: boolean;
  /** El canal del chat. Falta si no hay ninguno encendido. */
  channel?: LiveChannel;
}

export interface LiveChannel {
  id: string;
  state: ChannelState;
  /** Un recuento: del chat no llega nada más. */
  messagesPerMinute: number;
}

const MAX_ID_LENGTH = 40;
/** Más que esto no es un recuento: el evento llega de un bus sin token. */
const MAX_MESSAGES = 100_000;

function readChannel(value: unknown): LiveChannel | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { id, state, messagesPerMinute: count } = value as Record<string, unknown>;
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH) return undefined;
  const known = CHANNEL_STATES.find((candidate) => candidate === state);
  if (known === undefined) return undefined;
  if (typeof count !== 'number' || !Number.isInteger(count)) return undefined;
  if (count < 0 || count > MAX_MESSAGES) return undefined;
  return { id, state: known, messagesPerMinute: count };
}

/**
 * Comprueba un `live:changed` que llega del bus. `undefined` si no se
 * entiende, también si trae un canal que no se entiende: entonces la app se
 * queda con lo último que entendió.
 */
export function readLiveReport(value: unknown): LiveReport | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { enabled, channel } = value as Record<string, unknown>;
  if (typeof enabled !== 'boolean') return undefined;
  // Con la faceta apagada no hay canal, diga lo que diga el evento.
  if (!enabled || channel === undefined) return { enabled };
  const read = readChannel(channel);
  return read === undefined ? undefined : { enabled, channel: read };
}
