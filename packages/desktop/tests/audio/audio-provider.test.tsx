/**
 * Tests del audio global (P-07b, R-058 y R-119): la voz de Shiro no debe
 * cortarse al cambiar de pantalla y debe sonar aunque la respuesta llegue
 * con otra pantalla montada.
 *
 * `Audio` se sustituye con `vi.stubGlobal` para que el test valga igual
 * antes y después de introducir `AudioProvider`.
 */

import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type IEventBus,
} from '@proyecto-shiro/core';
import { BusProvider } from '../../src/bus-context';
import { CompanionProvider } from '../../src/state/companion-context';
import { AudioProvider } from '../../src/audio/audio-context';
import { useAudio } from '../../src/audio/use-audio';
import { AppearanceTab } from '../../src/screens/Shiro/AppearanceTab';
import { ConversationScreen } from '../../src/screens/Conversation/ConversationScreen';

// El Avatar mockeado deja ver qué `audioElement` recibe (riesgo B11).
vi.mock('../../src/components/Avatar', () => ({
  Avatar: ({ audioElement }: { audioElement?: unknown }) => (
    <div data-testid="avatar" data-has-audio={audioElement ? 'yes' : 'no'} />
  ),
}));

class FakeAudio {
  static instances: FakeAudio[] = [];
  crossOrigin: string | null = null;
  paused = true;
  private srcValue = '';
  private listeners = new Map<string, (() => void)[]>();

  constructor() {
    FakeAudio.instances.push(this);
  }
  get src(): string {
    return this.srcValue;
  }
  // Como el navegador: asignar '' a un audio con fuente dispara `error`.
  set src(value: string) {
    const hadSource = this.srcValue !== '';
    this.srcValue = value;
    if (value === '' && hadSource) this.trigger('error');
  }
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  addEventListener(event: string, listener: () => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }
  trigger(event: 'ended' | 'error'): void {
    for (const l of this.listeners.get(event) ?? []) l();
  }
}

function makeBus(): IEventBus<EventMap> {
  return new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
}

let showChat: (value: boolean) => void = () => undefined;

function Harness({ bus }: { bus: IEventBus<EventMap> }): JSX.Element {
  const [chat, setChat] = useState(true);
  showChat = setChat;
  const screens = chat ? <ConversationScreen /> : <p>otra pantalla</p>;
  return (
    <BusProvider bus={bus}>
      <CompanionProvider>
        <AudioProvider>{screens}</AudioProvider>
      </CompanionProvider>
    </BusProvider>
  );
}

const AUDIO = {
  url: '/audio/a.mp3',
  audioId: 'a',
  mimeType: 'audio/mpeg',
  userId: 'me',
  turnId: 't1',
};

describe('AudioProvider', () => {
  beforeEach(() => {
    FakeAudio.instances = [];
    vi.stubGlobal('Audio', FakeAudio);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
        unobserve = vi.fn();
      },
    );
    window.localStorage.removeItem('shiro:tts:muted');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('al pasar a un modo público calla la voz que sonaba; con uno privado, no', async () => {
    const bus = makeBus();
    const cancelled: EventMap['tts:cancel'][] = [];
    bus.on('tts:cancel', (p) => {
      cancelled.push(p);
    });
    const announce = (activity: 'gaming' | 'streaming', scope: 'private' | 'public') =>
      act(async () => {
        await bus.emit('presence:changed', {
          state: 'awake',
          activity,
          reason: 'activity',
          scope,
          userId: 'me',
        });
      });
    render(<Harness bus={bus} />);
    await act(async () => {
      await bus.emit('tts:audio', AUDIO);
    });

    await announce('gaming', 'private');
    expect(FakeAudio.instances[0]?.paused).toBe(false);
    expect(cancelled).toEqual([]);

    await announce('streaming', 'public');
    await waitFor(() => {
      expect(FakeAudio.instances[0]?.paused).toBe(true);
    });
    expect(cancelled).toEqual([{ audioId: 'a', userId: 'me' }]);
  });

  it('desmontar ConversationScreen no corta el audio ni emite tts:audio-ended', async () => {
    const bus = makeBus();
    const ended: EventMap['tts:audio-ended'][] = [];
    bus.on('tts:audio-ended', (p) => {
      ended.push(p);
    });
    render(<Harness bus={bus} />);

    await act(async () => {
      await bus.emit('tts:audio', AUDIO);
    });
    expect(FakeAudio.instances).toHaveLength(1);
    expect(FakeAudio.instances[0]?.paused).toBe(false);

    act(() => {
      showChat(false);
    });
    expect(screen.getByText('otra pantalla')).toBeDefined();

    expect(FakeAudio.instances[0]?.paused).toBe(false);
    expect(ended).toHaveLength(0);
  });

  it('un tts:audio que llega con otra pantalla montada suena y emite tts:audio-ended al terminar', async () => {
    const bus = makeBus();
    const ended: EventMap['tts:audio-ended'][] = [];
    bus.on('tts:audio-ended', (p) => {
      ended.push(p);
    });
    render(<Harness bus={bus} />);
    act(() => {
      showChat(false);
    });

    await act(async () => {
      await bus.emit('tts:audio', AUDIO);
    });
    expect(FakeAudio.instances).toHaveLength(1);
    expect(FakeAudio.instances[0]?.paused).toBe(false);

    act(() => {
      FakeAudio.instances[0]?.trigger('ended');
    });
    await waitFor(() => {
      expect(ended).toEqual([{ userId: 'me', audioId: 'a' }]);
    });
  });

  it('AppearanceTab dentro de AudioProvider pasa el audio que suena al Avatar', async () => {
    const bus = makeBus();
    render(
      <BusProvider bus={bus}>
        <CompanionProvider>
          <AudioProvider>
            <AppearanceTab />
          </AudioProvider>
        </CompanionProvider>
      </BusProvider>,
    );
    expect(screen.getByTestId('avatar').getAttribute('data-has-audio')).toBe('no');

    await act(async () => {
      await bus.emit('tts:audio', AUDIO);
    });
    expect(screen.getByTestId('avatar').getAttribute('data-has-audio')).toBe('yes');
  });

  it('pide el audio al servidor del bus que se le indica', async () => {
    const bus = makeBus();
    render(
      <BusProvider bus={bus}>
        <CompanionProvider>
          <AudioProvider hostUrl="ws://shiro-host.test:9000/bus">
            <p>app</p>
          </AudioProvider>
        </CompanionProvider>
      </BusProvider>,
    );

    await act(async () => {
      await bus.emit('tts:audio', AUDIO);
    });

    expect(FakeAudio.instances[0]?.src).toBe('http://shiro-host.test:9000/audio/a.mp3');
  });

  it('useAudio fuera de AudioProvider lanza un error claro', () => {
    // React vuelca el error esperado a stderr; se silencia para no ensuciar vitest.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(() => renderHook(() => useAudio())).toThrow(
        'useAudio debe usarse dentro de AudioProvider',
      );
    } finally {
      spy.mockRestore();
    }
  });
});
