/**
 * De quién es la barra espaciadora. Mantenerla habla con Shiro, pero también
 * pulsa el botón enfocado: con el foco puesto por teclado, es del botón.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import { useMicrophonePTT } from '../../src/audio/useMicrophonePTT';

const getUserMedia = vi.fn(() => new Promise<MediaStream>(() => undefined));

beforeEach(() => {
  getUserMedia.mockClear();
  vi.stubGlobal('AudioContext', class {});
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const bus = new EventBus<EventMap>({ logger: new Logger('error', { module: 'test' }) });

function Screen(): JSX.Element {
  useMicrophonePTT({ bus, userId: 'me' });
  return (
    <>
      <button>Menú</button>
      <button data-ptt>Micro</button>
      <textarea />
    </>
  );
}

/** Llega a un botón con el tabulador. */
function tabTo(name: string): HTMLElement {
  const button = screen.getByRole('button', { name });
  fireEvent.keyDown(document.body, { code: 'Tab' });
  button.focus();
  return button;
}

/** Pulsa un botón con el ratón, que también le deja el foco. */
function clickOn(name: string): HTMLElement {
  const button = screen.getByRole('button', { name });
  fireEvent.pointerDown(button);
  button.focus();
  fireEvent.click(button);
  return button;
}

/** Pulsa espacio sobre `target`; dice si el micro se puso en marcha. */
function space(target: Element | Window): boolean {
  fireEvent.keyDown(target, { code: 'Space' });
  return getUserMedia.mock.calls.length > 0;
}

describe('la barra espaciadora', () => {
  it('sin nada enfocado, habla', () => {
    render(<Screen />);
    expect(space(window)).toBe(true);
  });

  it('en un botón al que se llegó con el teclado, es del botón', () => {
    render(<Screen />);
    const event = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
    tabTo('Menú').dispatchEvent(event);
    expect(getUserMedia).not.toHaveBeenCalled();
    // Sin esto el navegador no llegaría a pulsar el botón.
    expect(event.defaultPrevented).toBe(false);
  });

  it('tras pulsar un botón con el ratón, sigue sirviendo para hablar', () => {
    render(<Screen />);
    expect(space(clickOn('Menú'))).toBe(true);
  });

  it('un clic en el botón que ya tenía el foco del teclado también se lo quita', () => {
    render(<Screen />);
    tabTo('Menú');
    expect(space(clickOn('Menú'))).toBe(true);
  });

  it('en el botón del micro habla siempre: es lo que hace ese botón', () => {
    render(<Screen />);
    expect(space(tabTo('Micro'))).toBe(true);
  });

  it('en el campo de texto escribe', () => {
    render(<Screen />);
    expect(space(screen.getByRole('textbox'))).toBe(false);
  });
});
