/**
 * Si la voz de Shiro está sonando (ADR 0036 §6, regla 5). La cola de turnos no
 * espera a la voz: un turno acaba cuando sale su `tts:audio` y el audio sigue
 * sonando en el cliente. Aquí se sigue cada audio desde que sale hasta que un
 * cliente dice que acabó o que lo cortó.
 *
 * Como la presencia, no tiene temporizadores (todo se resuelve al consultar)
 * y valida lo que llega por el bus, que puede venir de un cliente. Con dos
 * clientes no se garantiza nada (§10): el final que mande uno apaga el audio
 * para todos.
 */
import type { EventMap, IEventBus } from '@proyecto-shiro/core';

/**
 * Un audio deja de contar a los dos minutos de salir, aunque no llegue su
 * final: una señal perdida no puede dejar muda a Shiro.
 */
const VOICE_TIMEOUT_MS = 120_000;

export interface VoiceActivity {
  /** La voz de Shiro está sonando en algún cliente. */
  playing(): boolean;
  dispose(): void;
}

export function createVoiceActivity({
  bus,
  clientCount,
  now = Date.now,
}: {
  bus: IEventBus<EventMap>;
  clientCount: () => number;
  /** Para los tests. Sin ella, `Date.now`. */
  now?: () => number;
}): VoiceActivity {
  const startedAt = new Map<string, number>();
  const unsubscribers = [
    bus.on('tts:audio', (event) => {
      if (typeof event?.audioId === 'string') startedAt.set(event.audioId, now());
    }),
    bus.on('tts:audio-ended', (event) => {
      if (!event || typeof event !== 'object') return;
      const { audioId, turnId } = event;
      if (typeof audioId === 'string') startedAt.delete(audioId);
      // Con `turnId` y sin audio, ese turno no llegó a tener voz: otra que
      // esté sonando sigue.
      else if (audioId === undefined && turnId === undefined) startedAt.clear();
    }),
    bus.on('tts:cancel', (event) => {
      if (typeof event?.audioId === 'string') startedAt.delete(event.audioId);
    }),
  ];

  return {
    playing() {
      if (clientCount() === 0) {
        startedAt.clear();
        return false;
      }

      const cutoff = now() - VOICE_TIMEOUT_MS;
      for (const [audioId, start] of startedAt) {
        if (start <= cutoff) startedAt.delete(audioId);
      }
      return startedAt.size > 0;
    },
    dispose() {
      for (const unsubscribe of unsubscribers) unsubscribe();
      startedAt.clear();
    },
  };
}
