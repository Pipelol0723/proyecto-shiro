import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';
import { StrictMode } from 'react';
import { App } from '../src/App';
import type { ConnectionSource } from '../src/connection/connection-context';

vi.mock('../src/components/Avatar', () => ({ Avatar: () => null }));

function setup(initial: ReturnType<ConnectionSource['getState']> = 'open') {
  let state = initial;
  const listeners = new Set<Parameters<ConnectionSource['onStateChange']>[0]>();
  const source: ConnectionSource = {
    getState: () => state,
    onStateChange: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  function connect(next: typeof state): void {
    state = next;
    for (const listener of listeners) listener(next);
  }

  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  const report = vi.fn<(payload: EventMap['presence:reported']) => void>();
  bus.on('presence:reported', report);
  render(
    <StrictMode>
      <App bus={bus} connection={source} />
    </StrictMode>,
  );
  return { bus, connect, report };
}

afterEach(() => {
  localStorage.removeItem('shiro:tts:muted');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const initialReport = { userId: 'me', visible: true, muted: false, composing: false };

describe('presence:reported', () => {
  it('espera la conexión y vuelve a informar aunque los valores sigan iguales', () => {
    localStorage.setItem('shiro:tts:muted', 'true');
    const { connect, report } = setup('connecting');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    expect(report).not.toHaveBeenCalled();

    const expected = { ...initialReport, visible: false, muted: true };
    act(() => connect('open'));
    expect(report.mock.calls).toEqual([[expected]]);
    act(() => connect('open'));
    expect(report).toHaveBeenCalledTimes(1);

    act(() => {
      connect('closed');
      connect('open');
    });
    expect(report.mock.calls).toEqual([[expected], [expected]]);
  });

  it('informa de la visibilidad, el silencio y el borrador sin enviar su texto', () => {
    const { report } = setup();
    expect(report.mock.calls).toEqual([[initialReport]]);

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(document, new Event('visibilitychange'));
    const hidden = { ...initialReport, visible: false };
    expect(report.mock.calls).toEqual([[initialReport], [hidden]]);

    fireEvent.click(screen.getByRole('button', { name: 'Voz activada' }));
    const muted = { ...hidden, muted: true };
    expect(report).toHaveBeenLastCalledWith(muted);
    const draft = screen.getByRole('textbox');
    fireEvent.change(draft, { target: { value: 'Mensaje privado' } });
    fireEvent.change(draft, { target: { value: 'Otro mensaje privado' } });
    fireEvent.change(draft, { target: { value: '' } });
    expect(report.mock.calls).toEqual([
      [initialReport],
      [hidden],
      [muted],
      [{ ...muted, composing: true }],
      [muted],
    ]);
  });

  it('al salir, el dictado deja de contar y un mensaje a medio escribir no', async () => {
    const { bus, report } = setup();
    await act(async () => {
      await bus.emit('stt:listening', { userId: 'me' });
    });
    expect(report).toHaveBeenLastCalledWith({ ...initialReport, composing: true });

    fireEvent.click(screen.getByRole('button', { name: 'Sistema' }));
    expect(report).toHaveBeenLastCalledWith(initialReport);

    fireEvent.click(screen.getByRole('button', { name: 'Conversación' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Borrador' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sistema' }));
    fireEvent.click(screen.getByRole('button', { name: 'Conversación' }));
    expect(report.mock.calls).toEqual([
      [initialReport],
      [{ ...initialReport, composing: true }],
      [initialReport],
      [{ ...initialReport, composing: true }],
    ]);
  });

  it('desde otra pantalla cuenta el borrador del modo puesto, no el que quedó guardado', async () => {
    const { bus, report } = setup();
    const mode = (activity: 'streaming' | 'none'): Promise<void> =>
      act(() =>
        bus.emit('presence:changed', {
          state: 'awake',
          reason: 'asked',
          activity,
          scope: activity === 'none' ? 'private' : 'public',
          userId: 'me',
        }),
      );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Mensaje privado' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sistema' }));
    expect(report).toHaveBeenLastCalledWith({ ...initialReport, composing: true });
    await mode('streaming');
    expect(report).toHaveBeenLastCalledWith(initialReport);
    await mode('none');
    expect(report).toHaveBeenLastCalledWith({ ...initialReport, composing: true });

    // Y al revés: lo que se deja escrito en público cuenta con el modo puesto.
    await mode('streaming');
    fireEvent.click(screen.getByRole('button', { name: 'Conversación' }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hola, chat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sistema' }));
    expect(report).toHaveBeenLastCalledWith({ ...initialReport, composing: true });
    await mode('none');
    fireEvent.click(screen.getByRole('button', { name: 'Conversación' }));
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Mensaje privado');
  });
});
