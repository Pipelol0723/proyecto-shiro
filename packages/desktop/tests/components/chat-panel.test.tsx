import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { turnTrigger, type TriggerKind } from '@proyecto-shiro/core';
import { ChatPanel } from '../../src/screens/Conversation/ChatPanel';
import type { CompanionMessage } from '../../src/state/companion-reducer';

/** Avisa al panel de que cambió de alto. jsdom no trae `ResizeObserver`. */
let resized: () => void = () => undefined;
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  ['greeting', 'por su cuenta', 'Lo dijo por su cuenta, al abrir la app.'],
  ['return', 'por su cuenta', 'Lo dijo por su cuenta, al verte volver.'],
  ['silence', 'por su cuenta', 'Lo dijo por su cuenta, tras un rato de silencio.'],
  ['date', 'por su cuenta', 'Lo dijo por su cuenta, por una fecha que tenía apuntada.'],
  ['topic', 'por su cuenta', 'Lo dijo por su cuenta, para retomar algo que tenía apuntado.'],
  ['opinion', 'por su cuenta', 'Lo dijo por su cuenta, para opinar sobre lo que hablabais.'],
  ['break', 'por su cuenta', 'Lo dijo por su cuenta, para proponerte un descanso.'],
  ['improve', 'por su cuenta', 'Lo dijo por su cuenta, para proponer una mejora de sí misma.'],
  [undefined, 'por su cuenta', 'Lo dijo por su cuenta, sin que le escribieras.'],
  // Un aviso que pidió el dueño no es algo que Shiro dijo por su cuenta (ADR 0036 §7).
  ['reminder', 'recordatorio', 'Un aviso que le pediste.'],
] satisfies [TriggerKind | undefined, string, string][])(
  'etiqueta solo el mensaje propio con disparo %s',
  (kind, label, title) => {
    const timestamp = '2026-12-05T12:00:00.000Z';
    render(
      <ChatPanel
        open
        onToggle={vi.fn()}
        history={[
          {
            role: 'shiro',
            origin: 'shiro',
            text: 'Hola',
            timestamp,
            ...(kind !== undefined ? { trigger: turnTrigger(kind) } : {}),
          },
          { role: 'shiro', origin: 'user', text: 'Bien, ¿y tú?', timestamp },
          { role: 'user', text: 'Todo bien', timestamp },
        ]}
      />,
    );
    const marker = screen.getByText(label);
    expect(marker.title).toBe(title);
    expect(marker.previousElementSibling?.textContent).toBe('Shiro');
    expect(marker.closest('li')).toBe(screen.getAllByRole('listitem')[0]);
  },
);

describe('ChatPanel — por dónde se abre', () => {
  // jsdom no calcula alturas: cada mensaje mide 100 px y el panel enseña 300.
  const ROW = 100;
  const VIEW = 300;
  let view = VIEW;
  beforeEach(() => {
    view = VIEW;
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.children.length * ROW;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => view);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function messages(count: number, last: CompanionMessage['role'] = 'shiro'): CompanionMessage[] {
    return Array.from({ length: count }, (_, i) => ({
      role: i === count - 1 ? last : 'shiro',
      text: `Mensaje ${String(i + 1)}`,
      timestamp: '2026-12-24T12:00:00.000Z',
    }));
  }

  function panel(history: CompanionMessage[], open = true): JSX.Element {
    return <ChatPanel open={open} onToggle={vi.fn()} history={history} />;
  }

  /** Cuánto queda por bajar: 0 es el último mensaje a la vista. */
  function pending(): number {
    const list = screen.getByRole('list');
    return Math.max(0, list.scrollHeight - list.scrollTop - view);
  }

  /** El dueño sube a leer lo de antes. */
  function scrollUp(): void {
    const list = screen.getByRole('list');
    list.scrollTop = 200;
    fireEvent.scroll(list);
  }

  it('abre en el último mensaje, no en el primero', () => {
    render(panel(messages(19)));
    expect(pending()).toBe(0);
  });

  it('también si la conversación guardada llega con el panel ya abierto', () => {
    const { rerender } = render(panel([]));
    rerender(panel(messages(19)));
    expect(pending()).toBe(0);
  });

  it('al cerrarlo y volver a abrirlo, empieza otra vez por el último', () => {
    // La misma lista en los tres: lo que manda es que se abre, no que cambie.
    const history = messages(19);
    const { rerender } = render(panel(history));
    scrollUp();
    rerender(panel(history, false));
    rerender(panel(history));
    expect(pending()).toBe(0);
  });

  it('estando abajo, sigue a lo que Shiro va diciendo', () => {
    const { rerender } = render(panel(messages(19)));
    rerender(panel(messages(20)));
    expect(pending()).toBe(0);
  });

  it('estando abajo, si la ventana encoge el último mensaje sigue a la vista', () => {
    render(panel(messages(19)));
    // El navegador no deja pasar del final; jsdom, sí.
    screen.getByRole('list').scrollTop = 19 * ROW - VIEW;
    view = 200;
    expect(pending()).toBe(100);
    act(() => {
      resized();
    });
    expect(pending()).toBe(0);
  });

  it('si has subido a leer, cambiar el alto de la ventana no te mueve', () => {
    render(panel(messages(19)));
    scrollUp();
    view = 200;
    act(() => {
      resized();
    });
    expect(screen.getByRole('list').scrollTop).toBe(200);
  });

  it('si has subido a leer, una respuesta nueva no te mueve', () => {
    const { rerender } = render(panel(messages(19)));
    scrollUp();
    rerender(panel(messages(20)));
    expect(screen.getByRole('list').scrollTop).toBe(200);
  });

  it('al mandar un mensaje vuelve abajo, aunque hubieras subido', () => {
    const { rerender } = render(panel(messages(19)));
    scrollUp();
    rerender(panel(messages(20, 'user')));
    expect(pending()).toBe(0);
  });

  it('subir a leer después de mandarlo aguanta que el servidor lo acepte', () => {
    const sent = messages(20, 'user');
    const { rerender } = render(panel(sent));
    scrollUp();
    // Al aceptarse el turno la lista es otra, con los mismos mensajes.
    rerender(panel(sent.map((message) => ({ ...message, turnId: 't1' }))));
    expect(screen.getByRole('list').scrollTop).toBe(200);
  });

  it('si el historial se vacía mientras lees, el que llegue después se abre por el final', () => {
    const { rerender } = render(panel(messages(19)));
    scrollUp();
    rerender(panel([]));
    rerender(panel(messages(12)));
    expect(pending()).toBe(0);
  });
});
