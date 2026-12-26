/**
 * Repetir en voz algo que Shiro ya dijo (`tts:repeat`, ADR 0020, nota del
 * 2026-12-25): porque la voz se cortó o porque el dueño lo quiere oír otra vez.
 *
 * El texto llega de un cliente, así que no se dice sin más: tiene que estar en
 * la memoria del ámbito en que se pide, dicho por Shiro. Con eso un cliente no
 * puede poner palabras en su boca, y con un modo público puesto no repite algo
 * privado (ADR 0037 §6).
 *
 * Pasa por la cola de turnos, como cualquier cosa que suene, y no cuenta como
 * respuesta: no hay `llm:responded` ni se guarda otra vez. La voz se vuelve a
 * sintetizar, porque el audio anterior solo se guarda un minuto.
 */

import {
  isEmotion,
  type EventMap,
  type IEventBus,
  type ITTSModule,
  type Logger,
  type MemoryEntry,
  type MemoryScope,
} from '@proyecto-shiro/core';
import type { AudioCache } from '../audio/audio-cache.js';
import type { MemoryView } from '../memory/memory-views.js';
import type { UsageMeter } from '../usage/usage-meter.js';
import { dispatchTTS } from './conversation-flow.js';
import type { TurnQueue } from './turn-queue.js';

/** Hasta dónde mira hacia atrás: bastante más de lo que enseña el hilo. */
const LOOK_BACK_ENTRIES = 500;

/** Un id más largo que esto no se acepta: lo pone un cliente. */
const MAX_TURN_ID_LENGTH = 128;

export interface VoiceRepeatOptions {
  bus: IEventBus<EventMap>;
  /** La cola del servidor: la misma por la que pasan los turnos del dueño. */
  turns: TurnQueue;
  /** La memoria de cada ámbito, como en los turnos. */
  memoryFor: (scope: MemoryScope) => Pick<MemoryView, 'getRecent'>;
  tts: ITTSModule;
  audioCache: AudioCache | undefined;
  simulationSpeed: number;
  logger: Logger;
  /** El medidor de gasto: lo pide el dueño, así que se anota como suyo. */
  usage?: UsageMeter;
}

/** Escucha `tts:repeat`. Devuelve cómo dejar de hacerlo. */
export function wireVoiceRepeat(options: VoiceRepeatOptions): () => void {
  const { bus, turns, memoryFor, tts, audioCache, simulationSpeed, usage } = options;
  const logger = options.logger.child({ module: 'VoiceRepeat' });

  return bus.on('tts:repeat', (payload) => {
    if (!isRequest(payload)) {
      logger.warn('petición de repetir en voz mal formada: se ignora');
      return;
    }
    const { turnId, text, userId } = payload;
    // Quien lo pidió ya enseña que va a hablar: si no sale voz, se le dice.
    const noVoice = (): Promise<void> => bus.emit('tts:audio-ended', { userId, turnId });

    // Sin esperar: el turno puede tener otros delante.
    void turns.enqueue({
      turnId,
      origin: 'system',
      userId,
      run: async (signals, { scope }) => {
        const mute = AbortSignal.any([signals.cancelled, signals.ownerMovedOn]);
        const entry = await findSaid(text, userId, scope);
        if (entry === undefined) {
          await noVoice();
          return signals.cancelled.aborted ? 'cancelled' : 'silent';
        }
        const { emotion } = entry.metadata ?? {};
        const turnUsage = usage?.forTurn('user');
        let sounded = false;
        const speaking = dispatchTTS(
          bus,
          turnUsage?.meterTTS(tts) ?? tts,
          audioCache,
          entry.text,
          isEmotion(emotion) ? emotion : 'neutral',
          userId,
          turnId,
          simulationSpeed,
          logger,
          () => {
            sounded = true;
          },
          mute,
        );
        const muted = await (turnUsage === undefined
          ? speaking
          : speaking.finally(turnUsage.finish));
        if (signals.cancelled.aborted) return 'cancelled';
        if (muted) return 'silent';
        return sounded ? 'replied' : 'failed';
      },
    });
  });

  /** Lo último que Shiro dijo con ese mismo texto, o nada. */
  async function findSaid(
    text: string,
    userId: string,
    scope: MemoryScope,
  ): Promise<MemoryEntry | undefined> {
    try {
      const recent = [...(await memoryFor(scope).getRecent(userId, LOOK_BACK_ENTRIES))];
      const said = recent
        .reverse()
        .find((entry) => entry.role === 'assistant' && entry.text === text);
      if (said === undefined) logger.warn('piden repetir algo que no consta que dijera');
      return said;
    } catch (err) {
      logger.warn('no se pudo leer la memoria para repetir en voz', { err });
      return undefined;
    }
  }
}

/** El payload viene de fuera: los tipos no lo garantizan. */
function isRequest(payload: Record<keyof EventMap['tts:repeat'], unknown>): boolean {
  const { turnId, text, userId } = payload;
  return (
    typeof turnId === 'string' &&
    turnId.length > 0 &&
    turnId.length <= MAX_TURN_ID_LENGTH &&
    typeof text === 'string' &&
    text.trim() !== '' &&
    typeof userId === 'string'
  );
}
