/**
 * Avisos del sistema (ADR 0036 §1): un texto que arma el código, sin modelo,
 * y que Shiro dice como un turno más. Hoy los usa self-dev para su reporte
 * hablado (ADR 0023).
 *
 * El aviso pasa por la cola de turnos: espera al turno que esté en marcha y a
 * los mensajes del dueño que haya delante. Se entrega con origen `system` y
 * sin `tier`, porque no lo escribe ningún modelo (ADR 0036 §11).
 */

import { randomUUID } from 'node:crypto';
import type { EventMap, IEventBus, ITTSModule, Logger, MemoryScope } from '@proyecto-shiro/core';
import type { AudioCache } from '../audio/audio-cache.js';
import type { UsageMeter } from '../usage/usage-meter.js';
import { dispatchTTS } from './conversation-flow.js';
import type { TurnQueue } from './turn-queue.js';

type Emotion = EventMap['llm:responded']['emotion'];

export interface SystemNoticeOptions {
  bus: IEventBus<EventMap>;
  /** La cola del servidor: la misma por la que pasan los turnos del dueño. */
  turns: TurnQueue;
  tts: ITTSModule;
  audioCache: AudioCache | undefined;
  userId: string;
  simulationSpeed: number;
  logger: Logger;
  /** El medidor de gasto: la voz del aviso se anota con origen `system`. */
  usage?: UsageMeter;
  /**
   * Se llama con el aviso ya entregado y antes de su voz: para guardarlo en
   * el almacén del ámbito de su turno (ADR 0037 §6). Si lanza, queda en el log
   * y el aviso sigue.
   */
  onDelivered?: (text: string, emotion: Emotion, scope: MemoryScope) => void;
}

/**
 * Dice un aviso. Resuelve cuando el turno del aviso acaba, y no rechaza: un
 * aviso que falla o que se cancela no tumba a quien lo pidió.
 */
export type SystemNotice = (text: string, emotion: Emotion) => Promise<void>;

export function createSystemNotice(options: SystemNoticeOptions): SystemNotice {
  const { bus, turns, tts, audioCache, userId, simulationSpeed, logger, onDelivered } = options;
  return async (text, emotion) => {
    const turnId = randomUUID();
    await turns.enqueue({
      turnId,
      origin: 'system',
      userId,
      run: async (signals, { scope }) => {
        // Cancelado mientras esperaba su sitio: no se dice.
        if (signals.cancelled.aborted) return 'cancelled';
        await bus.emit('llm:responded', {
          text,
          emotion,
          userId,
          latencyMs: 0,
          turnId,
          origin: 'system',
        });
        try {
          onDelivered?.(text, emotion, scope);
        } catch (err) {
          logger.warn('no se pudo guardar el aviso del sistema — sigue con su voz', { err });
        }
        // Cancelado o dejado atrás por el dueño con el texto ya entregado: la
        // voz no sale. Solo cancelado deja de contar como dicho.
        const usage = options.usage?.forTurn('system');
        const speaking = dispatchTTS(
          bus,
          usage?.meterTTS(tts) ?? tts,
          audioCache,
          text,
          emotion,
          userId,
          turnId,
          simulationSpeed,
          logger,
          undefined,
          AbortSignal.any([signals.cancelled, signals.ownerMovedOn]),
        );
        const muted = await (usage === undefined ? speaking : speaking.finally(usage.finish));
        return muted && signals.cancelled.aborted ? 'cancelled' : 'replied';
      },
    });
  };
}
