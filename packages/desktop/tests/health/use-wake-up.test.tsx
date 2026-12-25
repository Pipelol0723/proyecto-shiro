/** El arranque visto desde el cliente: del servidor que no está al primer informe. */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type SystemHealthReport,
  type TransportState,
} from '@proyecto-shiro/core';
import { BusProvider } from '../../src/bus-context';
import { ConnectionProvider } from '../../src/connection/connection-context';
import { useWakeUp } from '../../src/health/use-wake-up';

function report(whisper: 'ok' | 'down'): SystemHealthReport {
  return {
    services: { ollama: 'ok', letta: 'ok', whisper },
    secrets: { anthropic: true, elevenlabs: true, gemini: true },
    checkedAt: '2026-12-24T12:00:00.000Z',
  };
}

let state: TransportState;
let notify: () => void;
const checks = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  checks.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mount(initial: TransportState) {
  state = initial;
  const source = {
    getState: () => state,
    onStateChange: (handler: (s: TransportState) => void) => {
      notify = () => {
        handler(state);
      };
      return () => undefined;
    },
  };
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  bus.on('system:health-check', checks);
  const wrapper = ({ children }: { children: ReactNode }): JSX.Element => (
    <BusProvider bus={bus}>
      <ConnectionProvider source={source}>{children}</ConnectionProvider>
    </BusProvider>
  );
  return { bus, ...renderHook(() => useWakeUp(), { wrapper }) };
}

function connection(next: TransportState): void {
  act(() => {
    state = next;
    notify();
  });
}
const wait = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};
const says = (bus: EventBus<EventMap>, whisper: 'ok' | 'down'): Promise<void> =>
  act(() => bus.emit('system:health', report(whisper)));

describe('useWakeUp', () => {
  it('busca el servidor, lo encuentra y espera su primer informe', async () => {
    const { bus, result } = mount('connecting');
    expect(result.current).toEqual({ phase: 'searching', health: null });
    connection('open');
    expect(result.current.phase).toBe('waking');
    await says(bus, 'ok');
    expect(result.current).toEqual({ phase: 'awake', health: report('ok') });
  });

  it('a los 15 s sin servidor lo da por no encontrado, aunque los reintentos cambien de estado', () => {
    const { result } = mount('connecting');
    wait(8000);
    connection('closed');
    wait(6900);
    expect(result.current.phase).toBe('searching');
    wait(200);
    expect(result.current.phase).toBe('unreached');
    connection('open');
    expect(result.current.phase).toBe('waking');
  });

  it('si el informe no llega, sigue sin él y lo vuelve a pedir', () => {
    const { result } = mount('open');
    wait(2900);
    expect(result.current.phase).toBe('waking');
    expect(checks).not.toHaveBeenCalled();
    wait(200);
    expect(result.current).toEqual({ phase: 'awake', health: null });
    expect(checks).toHaveBeenCalledTimes(1);
  });

  it('una vez despierta, un corte breve no se nota, uno largo es perder la conexión, y al volver sigue despierta', async () => {
    const { bus, result } = mount('open');
    await says(bus, 'ok');
    connection('closed');
    wait(900);
    expect(result.current.phase).toBe('awake');
    wait(200);
    expect(result.current.phase).toBe('lost');
    wait(20_000);
    expect(result.current.phase).toBe('lost');
    connection('open');
    expect(result.current.phase).toBe('awake');
  });

  it('con Whisper caído pregunta cada 30 s, y deja de preguntar al volver', async () => {
    const { bus, result } = mount('open');
    await says(bus, 'down');
    wait(60_500);
    expect(checks).toHaveBeenCalledTimes(2);
    await says(bus, 'ok');
    expect(result.current.health?.services.whisper).toBe('ok');
    wait(60_000);
    expect(checks).toHaveBeenCalledTimes(2);
  });

  it('con la ventana oculta o sin conexión no pregunta', async () => {
    const { bus } = mount('open');
    await says(bus, 'down');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    wait(60_500);
    visibility.mockReturnValue('visible');
    connection('closed');
    wait(60_000);
    expect(checks).not.toHaveBeenCalled();
  });
});
