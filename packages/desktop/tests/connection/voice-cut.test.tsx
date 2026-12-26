/**
 * Decisión del dueño (2026-11-13): si la conexión se cae mientras Shiro habla,
 * la voz se corta en local y el usuario ve un aviso claro. El aviso no sale si
 * no había voz sonando (de eso ya habla el escenario). Desde RD-4 es una fila
 * del hilo, bajo lo que estaba diciendo, y se queda hasta que lo repite.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type TransportState,
} from '@proyecto-shiro/core';
import { BusProvider } from '../../src/bus-context';
import { ConnectionProvider } from '../../src/connection/connection-context';
import { CompanionProvider } from '../../src/state/companion-context';
import { AudioProvider } from '../../src/audio/audio-context';
import { ConversationScreen } from '../../src/screens/Conversation/ConversationScreen';

vi.mock('../../src/components/Avatar', () => ({
  Avatar: () => <div data-testid="avatar" />,
}));

const NOTICE = 'Me quedé a medias';

// Como el navegador: asignar una cadena vacía a un audio con fuente dispara `error`.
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
  trigger(event: 'playing' | 'ended' | 'error'): void {
    for (const l of this.listeners.get(event) ?? []) l();
  }
}

function makeSource(initial: TransportState): {
  getState: () => TransportState;
  onStateChange: (h: (s: TransportState) => void) => () => void;
  set: (s: TransportState) => void;
} {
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

function setup(): {
  bus: EventBus<EventMap>;
  source: ReturnType<typeof makeSource>;
  ended: ReturnType<typeof vi.fn>;
  speak: () => Promise<FakeAudio | undefined>;
} {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  const source = makeSource('open');
  const ended = vi.fn();
  bus.on('tts:audio-ended', ended);
  render(
    <BusProvider bus={bus}>
      <ConnectionProvider source={source}>
        <CompanionProvider>
          <AudioProvider>
            <ConversationScreen />
          </AudioProvider>
        </CompanionProvider>
      </ConnectionProvider>
    </BusProvider>,
  );
  const speak = async (): Promise<FakeAudio | undefined> => {
    await act(async () => {
      await bus.emit('llm:responded', {
        text: 'hola',
        emotion: 'neutral',
        tier: 'local',
        latencyMs: 5,
      } as EventMap['llm:responded']);
      await bus.emit('tts:audio', {
        url: '/audio/a.mp3',
        audioId: 'a',
        mimeType: 'audio/mpeg',
        userId: 'me',
        turnId: 't1',
      });
    });
    return FakeAudio.instances.at(-1);
  };
  return { bus, source, ended, speak };
}

describe('caída de conexión mientras Shiro habla', () => {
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
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('corta el audio al perder la conexión y «Hablando» desaparece', async () => {
    const { source, speak } = setup();
    const audio = await speak();
    expect(audio?.paused).toBe(false);
    expect(screen.getByText('Hablando')).toBeTruthy();

    act(() => {
      source.set('closed');
    });

    expect(audio?.paused).toBe(true);
    expect(audio?.src).toBe('');
    expect(screen.queryByText('Hablando')).toBeNull();
  });

  it('muestra el aviso tras el corte, y no si no había audio sonando', async () => {
    const { source, speak } = setup();
    // Sin audio: la conexión cae y no hay aviso.
    act(() => {
      source.set('closed');
    });
    expect(screen.queryByText(NOTICE)).toBeNull();
    act(() => {
      source.set('open');
    });

    await speak();
    act(() => {
      source.set('closed');
    });
    expect(screen.getByText(NOTICE).closest('li')?.previousElementSibling?.textContent).toContain(
      'hola',
    );
    // También lo oye quien usa un lector de pantalla.
    expect(document.querySelector('[data-announcer]')?.textContent).toMatch(/^Me quedé a medias\./);
  });

  it('al reconectar sigue ahí, y con otro turno se queda como constancia', async () => {
    const { bus, source, speak } = setup();
    await speak();
    act(() => {
      source.set('closed');
    });
    act(() => {
      source.set('open');
    });
    await act(async () => {
      await bus.emit('user:message', { text: 'sigue', userId: 'me' });
      await bus.emit('llm:responded', {
        text: 'otra',
        emotion: 'neutral',
        tier: 'local',
        latencyMs: 5,
      } as EventMap['llm:responded']);
    });
    expect(screen.getByText(NOTICE)).toBeTruthy();
    // Pero ya no es lo último: no se anuncia otra vez.
    expect(document.querySelector('[data-announcer]')?.textContent).toBe('');
  });

  it('se puede repetir en voz desde la propia fila, que se va cuando suena', async () => {
    const { bus, source, speak } = setup();
    await speak();
    act(() => {
      source.set('closed');
    });
    const repeat = (): HTMLButtonElement =>
      within(screen.getByText(NOTICE).closest('li')!).getByRole('button', {
        name: 'Repetir en voz',
      });
    expect(repeat().title).toBe('Sin conexión no puedo.');
    expect(repeat().disabled).toBe(true);
    act(() => {
      source.set('open');
    });

    const asked = vi.fn<(payload: EventMap['tts:repeat']) => void>();
    bus.on('tts:repeat', asked);
    const ask = async (audioId: string): Promise<void> => {
      asked.mockClear();
      await act(async () => {
        fireEvent.click(repeat());
        await Promise.resolve();
      });
      expect(asked).toHaveBeenCalledTimes(1);
      expect(asked).toHaveBeenCalledWith(expect.objectContaining({ text: 'hola' }));
      expect(screen.getByText('Hablando')).toBeTruthy();
      await act(() =>
        bus.emit('tts:audio', {
          turnId: asked.mock.lastCall?.[0].turnId ?? '',
          audioId,
          url: `/audio/${audioId}.mp3`,
          mimeType: 'audio/mpeg',
          userId: 'me',
        }),
      );
      expect(screen.getByText(NOTICE)).toBeTruthy();
    };
    const play = (event: 'playing' | 'error'): Promise<void> =>
      act(async () => {
        FakeAudio.instances.at(-1)?.trigger(event);
        await Promise.resolve();
      });
    // Llegó pero no se puede reproducir: sigue a medias, y se puede volver a probar.
    await ask('a2');
    await play('error');
    expect(screen.getByText(NOTICE)).toBeTruthy();

    await ask('a3');
    await play('playing');
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('el corte no emite tts:audio-ended ni vuelve a cortar al reconectar', async () => {
    const { source, ended, speak } = setup();
    const audio = await speak();
    act(() => {
      source.set('closed');
    });
    // El `error` que dispara `src = ''` no cuenta como fin de audio.
    expect(ended).not.toHaveBeenCalled();
    act(() => {
      audio?.trigger('ended');
      source.set('open');
    });
    expect(ended).not.toHaveBeenCalled();
    expect(FakeAudio.instances).toHaveLength(1);
  });

  it('corta también un audio que aún está cargando (play() pendiente)', async () => {
    vi.spyOn(FakeAudio.prototype, 'play').mockImplementation(function (this: FakeAudio) {
      this.paused = false;
      return new Promise<void>(() => undefined);
    });
    const { source, ended, speak } = setup();
    const audio = await speak();
    act(() => {
      source.set('closed');
    });
    expect(audio?.paused).toBe(true);
    expect(audio?.src).toBe('');
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(ended).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('con la voz silenciada no hay audio que cortar y no sale el aviso', async () => {
    window.localStorage.setItem('shiro:tts:muted', 'true');
    try {
      const { source, speak } = setup();
      await speak();
      act(() => {
        source.set('closed');
      });
      expect(FakeAudio.instances).toHaveLength(0);
      expect(screen.queryByText(NOTICE)).toBeNull();
    } finally {
      window.localStorage.removeItem('shiro:tts:muted');
    }
  });
});
