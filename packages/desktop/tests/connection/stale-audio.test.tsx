/**
 * Una pérdida de conexión corta en local el audio TTS que suena (decisión del
 * dueño, 2026-11-13); el corte y su aviso se prueban en voice-cut.test.tsx.
 * Aquí se comprueba que, recuperada la conexión, enviar un mensaje con el
 * audio ya cortado sigue funcionando y no reinicia la voz vieja.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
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

class FakeAudio {
  static instances: FakeAudio[] = [];
  crossOrigin: string | null = null;
  paused = true;
  src = '';
  constructor() {
    FakeAudio.instances.push(this);
  }
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  addEventListener(): void {
    // sin eventos en este test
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

describe('audio TTS que sobrevive a una pérdida de conexión', () => {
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

  function mountConversation() {
    const bus = new EventBus<EventMap>({
      logger: new Logger('error', { module: 'test' }),
      transports: [new InProcessTransport()],
    });
    const source = makeSource('open');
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
    return { bus, source };
  }

  it.each(['texto', 'teclado'] as const)(
    'interrumpir por %s antes de la voz cancela solo el audio atrasado',
    async (input) => {
      vi.stubGlobal('AudioContext', class {});
      vi.stubGlobal('navigator', {
        mediaDevices: { getUserMedia: () => new Promise<MediaStream>(() => undefined) },
      });
      const { bus } = mountConversation();
      const cancel = vi.fn();
      const ended = vi.fn();
      const message = vi.fn();
      bus.on('tts:cancel', cancel);
      bus.on('tts:audio-ended', ended);
      bus.on('user:message', message);
      const user = { userId: 'me', origin: 'user' } as const;
      const reply = { ...user, text: 'hola', latencyMs: 1, emotion: 'neutral' } as const;
      const audio = { mimeType: 'audio/mpeg', userId: 'me', url: '/audio/a.mp3' };
      await act(async () => {
        await bus.emit('llm:responded', { ...reply, turnId: 'a' });
      });
      if (input === 'texto') {
        const box = screen.getByRole('textbox');
        fireEvent.change(box, { target: { value: 'otra pregunta' } });
        fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
        expect(message).toHaveBeenCalledWith({
          text: 'otra pregunta',
          userId: 'me',
          messageId: expect.any(String) as string,
        });
      } else {
        fireEvent.keyDown(window, { code: 'Space' });
      }
      await act(async () => {
        await bus.emit('turn:accepted', { ...user, turnId: 'b' });
        await bus.emit('tts:audio', { ...audio, turnId: 'a', audioId: 'voz-a' });
      });
      expect(FakeAudio.instances).toHaveLength(0);
      expect(cancel).toHaveBeenCalledWith({ userId: 'me', audioId: 'voz-a' });
      expect(ended).not.toHaveBeenCalled();
      expect(screen.getByText('Pensando…')).toBeDefined();
      if (input === 'teclado') {
        fireEvent.keyUp(window, { code: 'Space' });
        expect(
          screen.getByRole('button', { name: /Espera a que termine/ }).getAttribute('aria-pressed'),
        ).toBe('false');
      }
      await act(async () => {
        await bus.emit('llm:responded', { ...reply, turnId: 'b' });
        await bus.emit('tts:audio', { ...audio, turnId: 'b', audioId: 'voz-b' });
        await bus.emit('tts:audio-ended', { userId: 'me', audioId: 'voz-a' });
      });
      expect(FakeAudio.instances[0]?.paused).toBe(false);
      expect(screen.getByText('Hablando…')).toBeDefined();
    },
  );

  it('el fin inmediato de una voz silenciada devuelve el indicador al turno pendiente', async () => {
    const { bus } = mountConversation();
    const mute = screen.getByRole('button', { name: /Audio activo/ });
    fireEvent.click(mute);
    try {
      await act(async () => {
        await bus.emit('llm:responded', {
          userId: 'me',
          origin: 'system',
          turnId: 'a',
          text: 'aviso',
          emotion: 'neutral',
          latencyMs: 0,
        });
        await bus.emit('turn:accepted', { userId: 'me', origin: 'user', turnId: 'b' });
        await bus.emit('tts:audio', {
          userId: 'me',
          turnId: 'a',
          audioId: 'voz-a',
          url: '/audio/a.mp3',
          mimeType: 'audio/mpeg',
        });
      });
      expect(screen.queryByText('Hablando…')).toBeNull();
      expect(screen.getByText('Pensando…')).toBeDefined();
    } finally {
      fireEvent.click(mute);
    }
  });

  it('tras una pérdida de conexión el audio queda cortado y enviar un mensaje no lo reinicia', async () => {
    const { bus, source } = mountConversation();

    await act(async () => {
      await bus.emit('tts:audio', {
        url: '/audio/a.mp3',
        audioId: 'a',
        mimeType: 'audio/mpeg',
        userId: 'me',
        turnId: 't1',
      });
    });
    const audio = FakeAudio.instances[0];
    expect(audio?.paused).toBe(false);

    // Pérdida y recuperación: el audio se corta en la pérdida.
    act(() => {
      source.set('closed');
    });
    expect(audio?.paused).toBe(true);
    act(() => {
      source.set('open');
    });
    expect(audio?.paused).toBe(true);

    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'hola' } });
    await act(async () => {
      fireEvent.submit(input.closest('form')!);
      await Promise.resolve();
    });

    expect(audio?.paused).toBe(true);
  });
});
