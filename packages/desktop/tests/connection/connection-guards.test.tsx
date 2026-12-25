/**
 * Tests de las guardas de conexión que no cubre `connection.test.tsx`
 * (P-07a PR 2): parar el micro al perder la conexión, no quedarse en
 * 'saving' y la gracia de 1 s en la tarjeta de Sistema.
 */

import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type IEventBus,
  type TransportState,
} from '@proyecto-shiro/core';
import { BusProvider } from '../../src/bus-context';
import { ConnectionProvider } from '../../src/connection/connection-context';
import { CompanionProvider } from '../../src/state/companion-context';
import { AudioProvider } from '../../src/audio/audio-context';
import { ConversationScreen } from '../../src/screens/Conversation/ConversationScreen';
import { SystemScreen } from '../../src/screens/System/SystemScreen';
import { useSecretsSave } from '../../src/health/useSecretsSave';

const pttMock = vi.hoisted(() => ({
  state: 'recording',
  stop: vi.fn(() => Promise.resolve()),
  cancel: vi.fn(),
}));

vi.mock('../../src/audio/useMicrophonePTT', () => ({
  useMicrophonePTT: () => ({
    state: pttMock.state,
    error: null,
    start: vi.fn(() => Promise.resolve()),
    stop: pttMock.stop,
    cancel: pttMock.cancel,
  }),
}));
vi.mock('../../src/components/Avatar', () => ({
  Avatar: () => <div data-testid="avatar" />,
}));

interface FakeSource {
  getState: () => TransportState;
  onStateChange: (h: (s: TransportState) => void) => () => void;
  set: (s: TransportState) => void;
}

function makeSource(initial: TransportState): FakeSource {
  let state = initial;
  const handlers = new Set<(s: TransportState) => void>();
  return {
    getState: () => state,
    onStateChange: (h) => {
      handlers.add(h);
      return () => {
        handlers.delete(h);
      };
    },
    set: (next) => {
      state = next;
      for (const h of [...handlers]) h(next);
    },
  };
}

function makeBus(): IEventBus<EventMap> {
  return new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
}

function Tree({
  source,
  children,
  bus = makeBus(),
}: {
  source: FakeSource;
  children: ReactNode;
  bus?: IEventBus<EventMap>;
}): JSX.Element {
  return (
    <BusProvider bus={bus}>
      <ConnectionProvider source={source}>
        <CompanionProvider>
          <AudioProvider>{children}</AudioProvider>
        </CompanionProvider>
      </ConnectionProvider>
    </BusProvider>
  );
}

afterEach(() => {
  pttMock.state = 'recording';
  vi.useRealTimers();
  vi.unstubAllGlobals();
  pttMock.stop.mockClear();
  pttMock.cancel.mockClear();
});

function stubBrowser(): void {
  vi.stubGlobal('Audio', class {});
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    },
  );
}

describe('micro y conexión', () => {
  // Arrancando, porque la tecla se soltaría sin que nadie lo oiga; y al pasarlo a
  // texto, porque saldría en el historial un mensaje que el servidor no recibió.
  it.each([
    ['arrancando', 'requesting'],
    ['grabando', 'recording'],
    ['pasándolo a texto', 'finalizing'],
  ])('al perder la conexión con el micro %s, lo cancela sin pedir transcripción', (_, state) => {
    stubBrowser();
    pttMock.state = state;
    const source = makeSource('open');
    render(
      <Tree source={source}>
        <ConversationScreen />
      </Tree>,
    );
    expect(pttMock.cancel).not.toHaveBeenCalled();
    act(() => {
      source.set('closed');
    });
    expect(pttMock.cancel).toHaveBeenCalled();
    // stop() pediría la transcripción final y se emitiría un mensaje fantasma.
    expect(pttMock.stop).not.toHaveBeenCalled();
  });

  it('si se corta un dictado, al volver dice que no lo oyó', async () => {
    stubBrowser();
    const bus = makeBus();
    const source = makeSource('open');
    render(
      <Tree source={source} bus={bus}>
        <ConversationScreen />
      </Tree>,
    );
    await act(async () => {
      await bus.emit('stt:listening', { userId: 'me' });
    });
    act(() => {
      source.set('closed');
    });
    act(() => {
      source.set('open');
    });
    expect(screen.queryByText('Te escucho')).toBeNull();
    expect(screen.queryByText('No te he oído. Inténtalo otra vez.')).not.toBeNull();
  });
});

describe('useSecretsSave y pérdida de conexión', () => {
  it('si la conexión se cae mientras guarda, pasa a error en vez de quedarse en saving', () => {
    const bus = {
      on: () => () => undefined,
      emit: () => Promise.resolve(),
    } as unknown as IEventBus<EventMap>;
    const { result, rerender } = renderHook(({ c }) => useSecretsSave(bus, c), {
      initialProps: { c: true },
    });
    act(() => {
      result.current.save({ anthropic: 'k' });
    });
    expect(result.current.status).toBe('saving');
    rerender({ c: false });
    expect(result.current.status).toBe('error');
    expect(result.current.error).toMatch(/Sin conexión con el core-host/);
  });
});

describe('SystemScreen sin conexión', () => {
  it.each(['status', 'keys'] as const)(
    'arrancando en connecting, «%s» no muestra «sin datos» antes de la gracia; después sí',
    (tab) => {
      vi.useFakeTimers();
      stubBrowser();
      const source = makeSource('connecting');
      render(
        <Tree source={source}>
          <SystemScreen tab={tab} onTabChange={() => undefined} />
        </Tree>,
      );
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.queryByText('sin datos')).toBeNull();
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(screen.getAllByText('sin datos').length).toBeGreaterThan(0);
    },
  );

  it('una reconexión rápida (< 1 s) no hace aparecer la tarjeta de alerta', () => {
    vi.useFakeTimers();
    stubBrowser();
    const source = makeSource('open');
    render(
      <Tree source={source}>
        <SystemScreen tab="keys" onTabChange={() => undefined} />
      </Tree>,
    );
    act(() => {
      source.set('connecting');
    });
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => {
      source.set('open');
    });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('pasada la gracia sin conexión, aparece la tarjeta', () => {
    vi.useFakeTimers();
    stubBrowser();
    const source = makeSource('open');
    render(
      <Tree source={source}>
        <SystemScreen tab="keys" onTabChange={() => undefined} />
      </Tree>,
    );
    act(() => {
      source.set('closed');
    });
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(screen.getByRole('alert').textContent).toMatch(/core-host no responde/);
  });
});
