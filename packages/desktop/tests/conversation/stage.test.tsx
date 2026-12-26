/** El escenario de la conversación montado: estados, campo y avisos (RD-3). */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type SystemHealthReport,
  type TransportState,
} from '@proyecto-shiro/core';
import { App } from '../../src/App';
import { BusProvider } from '../../src/bus-context';
import { ConnectionProvider } from '../../src/connection/connection-context';
import { CompanionProvider } from '../../src/state/companion-context';
import { AudioProvider } from '../../src/audio/audio-context';
import { ConversationScreen } from '../../src/screens/Conversation/ConversationScreen';

const ptt = vi.hoisted(() => ({
  state: 'idle',
  error: null as string | null,
  whisperFailed: false,
  onLevel: undefined as ((level: number) => void) | undefined,
  start: vi.fn(() => Promise.resolve()),
  stop: vi.fn(() => Promise.resolve()),
  dismissError: vi.fn(),
}));
vi.mock('../../src/audio/useMicrophonePTT', () => ({
  useMicrophonePTT: ({ onLevel }: { onLevel?: (level: number) => void }) => {
    ptt.onLevel = onLevel;
    return { ...ptt, cancel: vi.fn() };
  },
}));
vi.mock('../../src/components/Avatar', () => ({
  Avatar: ({ presence }: { presence: string }) => (
    <div data-testid="avatar" data-presence={presence} />
  ),
}));

class SilentAudio {
  addEventListener = vi.fn();
  pause = vi.fn();
  play = (): Promise<void> => Promise.resolve();
}

let narrow: boolean;
let onNarrowChange: () => void;

beforeEach(() => {
  Object.assign(ptt, { state: 'idle', error: null, whisperFailed: false });
  ptt.start.mockClear();
  ptt.stop.mockClear();
  ptt.dismissError.mockClear();
  narrow = false;
  vi.stubGlobal('Audio', SilentAudio);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return narrow;
    },
    addEventListener: (_: string, listener: () => void) => {
      onNarrowChange = listener;
    },
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const HEALTH: SystemHealthReport = {
  services: { ollama: 'ok', letta: 'ok', whisper: 'ok' },
  secrets: { anthropic: true, elevenlabs: true, gemini: true },
  checkedAt: '2026-12-24T12:00:00.000Z',
};
const AWAKE = { phase: 'awake', health: HEALTH } as const;
const DEAF = {
  phase: 'awake',
  health: { ...HEALTH, services: { ...HEALTH.services, whisper: 'down' } },
} as const;

type ScreenProps = Parameters<typeof ConversationScreen>[0];

function mount(props: ScreenProps = {}, connection: TransportState = 'open') {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  const sent = vi.fn();
  bus.on('user:message', sent);
  let onConnection: ((state: TransportState) => void) | undefined;
  const source = {
    getState: () => connection,
    onStateChange: (listener: (state: TransportState) => void) => {
      onConnection = listener;
      return () => undefined;
    },
  };
  const tree = (): JSX.Element => (
    <BusProvider bus={bus}>
      <ConnectionProvider source={source}>
        <CompanionProvider>
          <AudioProvider>
            <ConversationScreen wakeUp={AWAKE} {...props} />
          </AudioProvider>
        </CompanionProvider>
      </ConnectionProvider>
    </BusProvider>
  );
  const { rerender, unmount } = render(tree());
  return {
    bus,
    sent,
    unmount,
    connection: (state: TransportState) => {
      connection = state;
      act(() => onConnection?.(state));
    },
    again: () => {
      rerender(tree());
    },
  };
}

const user = { userId: 'me', origin: 'user' } as const;
async function ask(
  bus: EventBus<EventMap>,
  text = '¿Qué quedó pendiente?',
  [messageId, turnId] = ['m1', 't1'],
): Promise<void> {
  await act(async () => {
    await bus.emit('user:message', { text, userId: 'me', messageId });
    await bus.emit('turn:accepted', { ...user, turnId, messageId });
  });
}
async function reply(bus: EventBus<EventMap>): Promise<void> {
  await act(() =>
    bus.emit('llm:responded', {
      ...user,
      turnId: 't1',
      text: 'Tres cosas.',
      emotion: 'neutral',
      latencyMs: 1,
    }),
  );
}
const field = (): HTMLTextAreaElement => screen.getByRole('textbox');
const mic = (): HTMLButtonElement => {
  const button = document.querySelector<HTMLButtonElement>('button[data-ptt]');
  if (button === null) throw new Error('no hay botón del micro');
  return button;
};

describe('arrancando', () => {
  it('dice qué va despertando y todavía no deja escribir', () => {
    mount({ wakeUp: { phase: 'searching', health: null } }, 'connecting');
    expect(screen.getByRole('status').textContent).toMatch(/Arrancando.*Estoy despertando/);
    const parts = within(screen.getByRole('list', { name: 'Lo que va despertando' }));
    expect(parts.getAllByRole('listitem').map((part) => part.textContent)).toEqual([
      'servidor: falta',
      'modelo local: falta',
      'memoria: falta',
      'oído: falta',
    ]);
    expect(field().disabled).toBe(true);
    expect(field().placeholder).toBe('Todavía no.');
    expect(screen.getByTestId('avatar').dataset.presence).toBe('waking');
  });

  it('con el servidor ya conectado se puede escribir, aunque falte su informe', () => {
    mount({ wakeUp: { phase: 'waking', health: null } });
    expect(screen.getByText('servidor').closest('li')?.textContent).toBe('servidor: listo');
    expect(field().disabled).toBe(false);
  });
});

describe('sin oído', () => {
  it('lo dice una vez, lleva a Sistema y deja escribir y volver a probar el micro', () => {
    const onOpenSystem = vi.fn();
    mount({ wakeUp: DEAF, onOpenSystem });
    expect(screen.getByText('No te oigo. Whisper está apagado.')).toBeDefined();
    expect(screen.getByText('Escribir sigue funcionando.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Sistema' }));
    expect(onOpenSystem).toHaveBeenCalledTimes(1);

    expect(mic().dataset.deaf).toBe('true');
    expect(mic().disabled).toBe(false);
    expect(field().disabled).toBe(false);
    expect(screen.getByTestId('avatar').dataset.presence).toBe('deaf');
  });

  it('un fallo de Whisper sustituye al aviso general y pide un informe nuevo', () => {
    Object.assign(ptt, { state: 'error', error: 'Whisper no contesta.', whisperFailed: true });
    const { bus, again } = mount({ wakeUp: DEAF, onOpenSystem: vi.fn() });
    expect(screen.getByRole('alert').textContent).toContain('Whisper no contesta.');
    expect(screen.queryByText('No te oigo. Whisper está apagado.')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Abrir Sistema' })).toHaveLength(1);

    const checks = vi.fn();
    bus.on('system:health-check', checks);
    Object.assign(ptt, { state: 'recording', error: null });
    again();
    Object.assign(ptt, { state: 'error', error: 'Whisper no contesta.' });
    again();
    expect(checks).toHaveBeenCalledTimes(1);
  });

  it('cuando Whisper vuelve, retira el aviso de que no contestaba', () => {
    Object.assign(ptt, { state: 'error', error: 'Whisper no contesta.', whisperFailed: true });
    const props: ScreenProps = { wakeUp: AWAKE };
    const { again } = mount(props);
    // Con un informe bueno de antes no se quita: aún no se sabe nada nuevo.
    expect(ptt.dismissError).not.toHaveBeenCalled();
    props.wakeUp = DEAF;
    again();
    expect(ptt.dismissError).not.toHaveBeenCalled();
    props.wakeUp = AWAKE;
    again();
    expect(ptt.dismissError).toHaveBeenCalledTimes(1);
  });

  it('si lo que falla es el micro, Sistema no pinta nada', () => {
    Object.assign(ptt, { state: 'error', error: 'No encuentro ningún micrófono.' });
    mount({ onOpenSystem: vi.fn() });
    expect(screen.getByRole('alert').textContent).toBe('No encuentro ningún micrófono.');
    expect(screen.queryByRole('button', { name: 'Abrir Sistema' })).toBeNull();
  });

  it('si el dictado llega vacío, dice que no te ha oído hasta que vuelves a hablar', async () => {
    const { bus, sent } = mount();
    await act(() => bus.emit('stt:transcribed', { text: ' ', userId: 'me', isFinal: true }));
    expect(screen.getByRole('status').textContent).toContain('No te he oído.');
    expect(sent).not.toHaveBeenCalled();
    await act(() => bus.emit('stt:listening', { userId: 'me' }));
    expect(screen.queryByText(/No te he oído/)).toBeNull();
  });
});

describe('te escucho', () => {
  it('enseña lo que va entendiendo y mueve el medidor con la voz', async () => {
    ptt.state = 'recording';
    const { bus } = mount();
    await act(async () => {
      await bus.emit('stt:listening', { userId: 'me' });
      await bus.emit('stt:partial', { text: 'qué quedó', userId: 'me' });
    });
    expect(screen.getByRole('status').textContent).toBe('Te escucho');
    expect(screen.getByText('qué quedó')).toBeDefined();
    expect(screen.getByText('Suelta y lo envío.')).toBeDefined();
    expect(field().placeholder).toBe('Hablando…');

    act(() => ptt.onLevel?.(0.5));
    const meter = document.querySelector<HTMLElement>('[data-meter]');
    expect(meter?.style.getPropertyValue('--mic-level')).toBe('0.50');
  });

  it('al soltar ya no escucha: ni medidor, ni otro dictado hasta acabar con este', async () => {
    ptt.state = 'finalizing';
    const { bus } = mount();
    await act(() => bus.emit('stt:listening', { userId: 'me' }));
    expect(screen.getByRole('status').textContent).toBe('Un momento');
    expect(screen.queryByText('Suelta y lo envío.')).toBeNull();
    expect(screen.getByText('Lo estoy pasando a texto.')).toBeDefined();
    expect(document.querySelector('[data-meter]')).toBeNull();
    expect(mic().disabled).toBe(true);
    expect(mic().title).toBe('Estoy pasando a texto lo que has dicho');
  });

  it('pasar el ratón por encima del micro no corta un dictado con Espacio', () => {
    ptt.state = 'recording';
    mount();
    fireEvent.pointerOver(mic());
    fireEvent.pointerOut(mic());
    fireEvent.pointerLeave(mic());
    expect(ptt.stop).not.toHaveBeenCalled();
    fireEvent.pointerUp(mic());
    expect(ptt.stop).toHaveBeenCalledTimes(1);
  });
});

describe('pensando', () => {
  it('repite lo que le preguntaste y deja ir escribiendo, pero no enviar', async () => {
    const { bus, sent } = mount();
    await ask(bus);
    sent.mockClear();
    expect(screen.getByRole('status').textContent).toBe('Pensando');
    expect(screen.getByText('«¿Qué quedó pendiente?»')).toBeDefined();

    fireEvent.change(field(), { target: { value: 'otra cosa' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(sent).not.toHaveBeenCalled();
    expect(field().value).toBe('otra cosa');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Enviar' }).disabled).toBe(true);
  });
});

describe('hablando', () => {
  it('«Detener» ocupa el sitio de «Enviar» y corta la voz; con algo escrito, vuelve «Enviar»', async () => {
    const { bus } = mount();
    await ask(bus);
    await reply(bus);
    expect(screen.getByRole('status').textContent).toBe('Hablando');
    const stop = screen.getByRole('button', { name: 'Detener' });

    fireEvent.change(field(), { target: { value: 'espera' } });
    expect(screen.getByRole('button', { name: 'Enviar' })).toBe(stop);
    fireEvent.change(field(), { target: { value: '' } });

    stop.focus();
    fireEvent.click(stop);
    expect(screen.getByRole('status').textContent).toBe('En reposo');
    // El mismo botón: quien lo pulsa con el teclado no pierde el foco.
    expect(document.activeElement).toBe(stop);

    // La voz que aún no había llegado tampoco suena.
    const cancelled = vi.fn();
    bus.on('tts:cancel', cancelled);
    await act(() =>
      bus.emit('tts:audio', {
        userId: 'me',
        turnId: 't1',
        audioId: 'a1',
        url: '/audio/a1.mp3',
        mimeType: 'audio/mpeg',
      }),
    );
    expect(cancelled).toHaveBeenCalledWith({ userId: 'me', audioId: 'a1' });
  });

  it('Escape también la detiene, salvo que haya un permiso por contestar', async () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'alertdialog');
    document.body.append(dialog);
    // El diálogo ya escuchaba antes y se cierra con esa misma pulsación.
    window.addEventListener(
      'keydown',
      () => {
        dialog.remove();
      },
      { once: true },
    );
    const { bus } = mount();
    await ask(bus);
    await reply(bus);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(dialog.isConnected).toBe(false);
    expect(screen.getByRole('status').textContent).toBe('Hablando');

    // Ese Escape cierra las sugerencias de un teclado asiático.
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true });
    expect(screen.getByRole('status').textContent).toBe('Hablando');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('status').textContent).toBe('En reposo');
  });
});

describe('la respuesta sin voz', () => {
  const NEXT = { userId: 'me', turnId: 't1', audioId: 'a1' };
  async function muted(): Promise<ReturnType<typeof mount>> {
    window.localStorage.setItem('shiro:tts:muted', 'true');
    const mounted = mount();
    await ask(mounted.bus);
    await reply(mounted.bus);
    await act(() =>
      mounted.bus.emit('tts:audio', { ...NEXT, url: '/audio/a1.mp3', mimeType: 'audio/mpeg' }),
    );
    expect(screen.getByRole('status').textContent).toBe('En reposo');
    return mounted;
  }
  const caption = (): Element | null => document.querySelector('[data-caption]');
  const live = (): string | null | undefined =>
    document.querySelector('[aria-live="polite"]:not([role])')?.textContent;
  const goPublic = (bus: EventBus<EventMap>): Promise<void> =>
    act(() =>
      bus.emit('presence:changed', {
        state: 'awake',
        activity: 'streaming',
        reason: 'asked',
        scope: 'public',
        userId: 'me',
      }),
    );

  it('con el historial plegado, lo último que dijo se queda a la vista hasta el turno siguiente', async () => {
    narrow = true;
    const { bus } = await muted();
    expect(caption()?.textContent).toBe('Tres cosas.');
    await ask(bus, 'otra');
    expect(caption()).toBeNull();
  });

  it('con el historial abierto no se repite: ya está ahí', async () => {
    await muted();
    expect(caption()).toBeNull();
  });

  it('un lector de pantalla la lee, porque no la va a oír, y no queda nada privado al pasar a público', async () => {
    const { bus } = await muted();
    expect(live()).toBe('Tres cosas.');
    await goPublic(bus);
    expect(document.body.textContent).not.toContain('Tres cosas.');
  });

  it('también la lee si llega con el micro pulsado', async () => {
    window.localStorage.setItem('shiro:tts:muted', 'true');
    const { bus } = mount();
    await ask(bus);
    await act(() => bus.emit('stt:listening', { userId: 'me' }));
    await reply(bus);
    await act(() =>
      bus.emit('tts:audio', { ...NEXT, url: '/audio/a1.mp3', mimeType: 'audio/mpeg' }),
    );
    expect(screen.getByRole('status').textContent).toBe('Te escucho');
    expect(live()).toBe('Tres cosas.');
  });

  it('no lee como nueva una respuesta que llega con el historial', async () => {
    const { bus } = await muted();
    fireEvent.click(screen.getByRole('button', { name: 'Voz silenciada' }));
    await goPublic(bus);
    await act(() =>
      bus.emit('memory:snapshot', {
        userId: 'me',
        scope: 'public',
        entries: [
          {
            id: 'p1',
            role: 'assistant',
            text: 'Hola, chat.',
            userId: 'me',
            timestamp: '2026-12-20T10:00:00.000Z',
          },
        ],
      }),
    );
    expect(document.body.textContent).toContain('Hola, chat.');
    expect(live()).toBe('');
  });

  it('con la voz puesta no la lee encima', async () => {
    const { bus } = mount();
    await ask(bus);
    await reply(bus);
    expect(live()).toBe('');
  });
});

describe('el campo', () => {
  it('Intro envía, y Mayúsculas + Intro y el Intro de un teclado asiático no', () => {
    const { sent } = mount();
    fireEvent.change(field(), { target: { value: ' hola ' } });
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
    expect(sent).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ text: 'hola' }));
    expect(field().value).toBe('');
  });

  it('el botón de la voz dice cómo está y la cambia', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Voz activada' }));
    expect(screen.getByRole('button', { name: 'Voz silenciada' })).toBeDefined();
  });
});

describe('el historial en una ventana estrecha', () => {
  const opened = (): string | null =>
    within(screen.getByRole('complementary', { name: 'Historial' }))
      .getByRole('button')
      .getAttribute('aria-expanded');

  it('empieza plegado, se puede abrir, y en una ancha vuelve a como estaba', () => {
    narrow = true;
    mount();
    expect(opened()).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: /Abrir chat/ }));
    expect(opened()).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Cerrar chat/ }));

    narrow = false;
    act(() => {
      onNarrowChange();
    });
    expect(opened()).toBe('true');
  });

  it('recuerda cómo lo dejaste al volver a abrir la app, cada ancho lo suyo', () => {
    const first = mount();
    fireEvent.click(screen.getByRole('button', { name: /Cerrar chat/ }));
    first.unmount();

    mount();
    expect(opened()).toBe('false');
    narrow = true;
    act(() => {
      onNarrowChange();
    });
    fireEvent.click(screen.getByRole('button', { name: /Abrir chat/ }));
    narrow = false;
    act(() => {
      onNarrowChange();
    });
    expect(opened()).toBe('false');
  });
});

describe('un turno que falla', () => {
  const noKey = { ...user, turnId: 't1', reason: 'missing-key', tier: 'cloud' } as const;
  const ollamaDown = { ...user, turnId: 't1', reason: 'unavailable', tier: 'local' } as const;
  const at = '2026-12-25T20:00:00.000Z';
  const thread = (): HTMLElement => screen.getByRole('log');
  const stage = (): HTMLElement => screen.getByRole('region', { name: 'Escenario' });
  /** Lo que oye quien usa un lector de pantalla. */
  const announced = (): string | null | undefined =>
    stage().querySelector('[data-announcer]')?.textContent;
  async function fail(bus: EventBus<EventMap>): Promise<void> {
    await ask(bus);
    await act(async () => {
      await bus.emit('llm:failed', noKey);
      await bus.emit('llm:failed', ollamaDown);
      await bus.emit('turn:ended', { ...user, turnId: 't1', outcome: 'failed' });
    });
  }

  it('queda en el hilo, no en el escenario, y vuelve a escuchar', async () => {
    const { bus } = mount();
    await fail(bus);
    expect(within(thread()).getByText('No pude responder')).toBeDefined();
    expect(within(thread()).getByText(/Ollama/)).toBeDefined();
    expect(within(stage()).queryByRole('button', { name: 'Reintentar' })).toBeNull();
    expect(announced()).toMatch(/^No pude responder\..*clave.*Ollama/);
    expect(screen.getByRole('status').textContent).toBe('En reposo');
  });

  it('con el historial plegado se ve bajo Shiro, con sus botones, hasta el turno siguiente', async () => {
    narrow = true;
    const { bus } = mount();
    await fail(bus);
    expect(within(stage()).getByText('No pude responder')).toBeDefined();
    expect(within(stage()).getByRole('button', { name: 'Reintentar' })).toBeDefined();
    await ask(bus, 'otra', ['m2', 't2']);
    expect(within(stage()).queryByText('No pude responder')).toBeNull();
  });

  it('«Reintentar» vuelve a mandar el mismo mensaje, y el fallo se queda como constancia', async () => {
    const { bus, sent } = mount();
    await fail(bus);
    sent.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
      await Promise.resolve();
    });
    expect(sent).toHaveBeenCalledTimes(1);
    const again = sent.mock.calls[0]?.[0] as EventMap['user:message'];
    expect(again.text).toBe('¿Qué quedó pendiente?');
    expect(again.messageId).not.toBe('m1');
    expect(screen.getByText('No pude responder')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('volver a pulsar el micro no hace que un lector de pantalla lo oiga otra vez', async () => {
    narrow = true;
    const { bus } = mount();
    await fail(bus);
    await act(() => bus.emit('stt:listening', { userId: 'me' }));
    expect(announced()).toMatch(/^No pude responder\./);
    // A la vista sí se quita: ahora toca lo que se está dictando.
    expect(within(stage()).queryByRole('button', { name: 'Reintentar' })).toBeNull();
  });

  it('tras un corte, no se da por perdido hasta saber cómo acabó', async () => {
    const { bus, connection } = mount();
    await ask(bus);
    await act(() => bus.emit('llm:failed', noKey));
    connection('closed');
    connection('open');
    expect(within(thread()).queryByText('No pude responder')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();

    await act(() =>
      bus.emit('memory:snapshot', {
        userId: 'me',
        pendingTurnIds: [],
        entries: [
          { id: 't1', role: 'user', text: '¿Qué quedó pendiente?', timestamp: at, userId: 'me' },
          {
            id: 'r1',
            role: 'assistant',
            text: 'Tres cosas.',
            timestamp: at,
            userId: 'me',
            metadata: { turnId: 't1', tier: 'local' },
          },
        ],
      }),
    );
    expect(within(thread()).getByText('Contesté con el modelo local')).toBeDefined();
    expect(within(thread()).getByText('Tres cosas.')).toBeDefined();
  });

  it('«Revisar la clave» solo sale si es eso lo que falla', async () => {
    const onCheckKey = vi.fn();
    const { bus } = mount({ onCheckKey });
    await ask(bus);
    await act(() => bus.emit('llm:failed', ollamaDown));
    expect(screen.queryByRole('button', { name: 'Revisar la clave' })).toBeNull();
    await act(() => bus.emit('llm:failed', noKey));
    fireEvent.click(screen.getByRole('button', { name: 'Revisar la clave' }));
    expect(onCheckKey).toHaveBeenCalledTimes(1);
  });

  it('mientras el modelo local lo intenta, lo cuenta; con su respuesta, no lo repite', async () => {
    const { bus } = mount();
    await ask(bus);
    await act(() => bus.emit('llm:failed', noKey));
    expect(within(thread()).getByText('Pruebo con el modelo local')).toBeDefined();
    expect(announced()).toMatch(/^Pruebo con el modelo local\./);
    await reply(bus);
    expect(within(thread()).getByText('Contesté con el modelo local')).toBeDefined();
    expect(announced()).toBe('');
  });
});

describe('repetir en voz', () => {
  const repeat = (): HTMLButtonElement => screen.getByRole('button', { name: 'Repetir en voz' });

  it('pide otra vez ese texto y lo dice como cualquier otra frase', async () => {
    const { bus } = mount();
    await ask(bus);
    await reply(bus);
    expect(repeat().title).toBe('Ya estoy hablando.');
    fireEvent.click(screen.getByRole('button', { name: 'Detener' }));
    expect(repeat().disabled).toBe(false);

    const asked = vi.fn();
    bus.on('tts:repeat', asked);
    await act(async () => {
      fireEvent.click(repeat());
      await Promise.resolve();
    });
    expect(asked).toHaveBeenCalledWith({
      turnId: expect.any(String) as string,
      text: 'Tres cosas.',
      userId: 'me',
    });
    expect(screen.getByRole('status').textContent).toBe('Hablando');
    expect(document.querySelector('[data-caption]')?.textContent).toBe('Tres cosas.');
  });

  it('silenciada no puede, y lo dice', async () => {
    window.localStorage.setItem('shiro:tts:muted', 'true');
    const { bus } = mount();
    await ask(bus);
    await reply(bus);
    await act(() => bus.emit('tts:audio-ended', { userId: 'me' }));
    expect(repeat().disabled).toBe(true);
    expect(repeat().title).toBe('Estoy silenciada en este dispositivo.');
  });
});

it('al cambiar de historial, el nuevo se abre por el final y no donde se leía el otro', async () => {
  const { bus } = mount();
  const show = (scope: 'public' | 'private', text: string): Promise<void> =>
    act(async () => {
      await bus.emit('presence:changed', {
        state: 'awake',
        reason: 'asked',
        activity: scope === 'public' ? 'streaming' : 'none',
        scope,
        userId: 'me',
      });
      await bus.emit('memory:snapshot', {
        userId: 'me',
        scope,
        entries: [
          { id: text, role: 'user', text, timestamp: '2026-12-25T20:00:00.000Z', userId: 'me' },
        ],
      });
    });
  await show('public', 'hola, chat');
  const log = screen.getByRole('log');
  Object.defineProperties(log, { scrollHeight: { value: 900 }, clientHeight: { value: 100 } });
  await show('public', 'hola otra vez');
  log.scrollTop = 0;
  fireEvent.scroll(log);
  expect(screen.getByRole('button', { name: 'Ir al último' })).toBeDefined();

  await show('private', 'esto es privado');
  expect(screen.getByText('esto es privado')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Ir al último' })).toBeNull();
});

describe('en la app', () => {
  it('sin conexión lo dice el escenario, sin nada flotando; en los otros destinos sí flota', () => {
    vi.useFakeTimers();
    let state: TransportState = 'open';
    const handlers = new Set<(s: TransportState) => void>();
    render(
      <App
        connection={{
          getState: () => state,
          onStateChange: (handler) => {
            handlers.add(handler);
            return () => handlers.delete(handler);
          },
        }}
      />,
    );
    act(() => {
      state = 'closed';
      handlers.forEach((handler) => {
        handler(state);
      });
    });
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(screen.getByText(/Perdí el contacto con mi servidor/)).toBeDefined();
    expect(screen.queryByText(/reintentando/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Shiro' }));
    expect(screen.getByText(/reintentando/)).toBeDefined();
    // Al volver no empieza a contar de cero: seguiría pareciendo que está.
    fireEvent.click(screen.getByRole('button', { name: 'Conversación' }));
    expect(screen.getByText(/Perdí el contacto con mi servidor/)).toBeDefined();
  });

  it('«Abrir Sistema» lleva al estado de los servicios', async () => {
    const bus = new EventBus<EventMap>({
      logger: new Logger('error', { module: 'test' }),
      transports: [new InProcessTransport()],
    });
    render(<App bus={bus} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sistema' }));
    fireEvent.click(screen.getByRole('button', { name: 'Claves' }));
    fireEvent.click(screen.getByRole('button', { name: 'Conversación' }));
    await act(() => bus.emit('system:health', DEAF.health));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir Sistema' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sistema');
    expect(screen.getByRole('button', { name: 'Estado' }).getAttribute('aria-current')).toBe(
      'page',
    );
  });
});
