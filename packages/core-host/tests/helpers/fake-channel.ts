/**
 * Un canal público de mentira (ADR 0039 §2), para probar lo que usa un canal
 * sin red: cumple el contrato y deja decir desde el test cómo le va.
 */

import type { ChannelState, ChannelStatus, IPublicChannel } from '@proyecto-shiro/core';

type RunningState = Exclude<ChannelState, 'idle'>;

export interface FakeChannelOptions {
  id?: string;
  /** Cómo acaba el primer intento de conectar. De partida, conectado. */
  outcome?: RunningState;
  /** A quién avisa cuando cambia cómo le va. */
  onChange?: () => void;
}

export interface FakeChannel extends IPublicChannel {
  /** Cuántas veces se le pidió arrancar y parar. */
  readonly starts: number;
  readonly stops: number;
  /** Cambia cómo le va, como si lo trajera la red, y avisa. Parado no hace nada. */
  set(state: RunningState, messagesPerMinute?: number): void;
}

export function createFakeChannel(options: FakeChannelOptions = {}): FakeChannel {
  const { id = 'fake', outcome = 'connected', onChange } = options;
  let state: ChannelState = 'idle';
  let messages = 0;
  let starts = 0;
  let stops = 0;

  const change = (next: ChannelState, count: number): void => {
    const changed = next !== state || count !== messages;
    state = next;
    messages = count;
    if (changed) onChange?.();
  };

  return {
    id,
    get starts() {
      return starts;
    },
    get stops() {
      return stops;
    },
    start(signal: AbortSignal): Promise<void> {
      starts += 1;
      try {
        signal.throwIfAborted();
      } catch (reason) {
        return Promise.reject(reason instanceof Error ? reason : new Error('abortado'));
      }
      if (state === 'idle') change(outcome, 0);
      return Promise.resolve();
    },
    status(): ChannelStatus {
      return { state, messagesPerMinute: state === 'connected' ? messages : 0 };
    },
    stop(): Promise<void> {
      stops += 1;
      change('idle', 0);
      return Promise.resolve();
    },
    set(next: RunningState, messagesPerMinute = 0): void {
      if (state !== 'idle') change(next, messagesPerMinute);
    },
  };
}
