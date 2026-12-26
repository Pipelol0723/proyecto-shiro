import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { turnTrigger, type TriggerKind } from '@proyecto-shiro/core';
import { ChatPanel, type ChatPanelProps } from '../../src/screens/Conversation/ChatPanel';
import type { CompanionMessage } from '../../src/state/companion-reducer';

// jsdom no trae `ResizeObserver`: estos dos dicen qué cambió de alto, y solo se
// entera quien lo estaba mirando.
let observed: Element[];
let notify: () => void;
function panelResized(): void {
  if (observed.includes(screen.getByRole('log'))) notify();
}
function contentResized(): void {
  const panel = screen.getByRole('log');
  if (observed.some((el) => el !== panel && panel.contains(el))) notify();
}
beforeEach(() => {
  observed = [];
  notify = () => undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe(el: Element): void {
        observed.push(el);
      }
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** El panel abierto y con conexión, salvo que la prueba diga otra cosa. */
function panel(history: CompanionMessage[], over: Partial<ChatPanelProps> = {}): JSX.Element {
  return (
    <ChatPanel
      open
      onToggle={vi.fn()}
      history={history}
      pendingTurnIds={[]}
      subtitle=""
      actions={{ repeat: vi.fn(), retry: vi.fn() }}
      {...over}
    />
  );
}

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
      panel([
        {
          role: 'shiro',
          origin: 'shiro',
          text: 'Hola',
          timestamp,
          ...(kind !== undefined ? { trigger: turnTrigger(kind) } : {}),
        },
        { role: 'shiro', origin: 'user', text: 'Bien, ¿y tú?', timestamp },
        { role: 'user', text: 'Todo bien', timestamp },
      ]),
    );
    const marker = screen.getByText(label);
    expect(marker.title).toBe(title);
    expect(marker.previousElementSibling?.textContent).toBe('Shiro');
    expect(marker.closest('li')?.textContent).toContain('Hola');
  },
);

describe('ChatPanel — por dónde se abre', () => {
  // jsdom no calcula alturas: cada fila mide 100 px y el panel enseña 300.
  const ROW = 100;
  const VIEW = 300;
  let view = VIEW;
  beforeEach(() => {
    view = VIEW;
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.querySelectorAll('li').length * ROW;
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

  const thread = (): HTMLElement => screen.getByRole('log');

  /** Cuánto queda por bajar: 0 es el último mensaje a la vista. */
  function pending(): number {
    return Math.max(0, thread().scrollHeight - thread().scrollTop - view);
  }

  /** El dueño sube a leer lo de antes. */
  function scrollUp(): void {
    thread().scrollTop = 200;
    fireEvent.scroll(thread());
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
    rerender(panel(history, { open: false }));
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
    thread().scrollTop = thread().scrollHeight - VIEW;
    view = 200;
    expect(pending()).toBe(100);
    act(() => {
      panelResized();
    });
    expect(pending()).toBe(0);
  });

  // El desplazamiento se avisa un fotograma después: si mientras tanto llega un
  // aviso a la zona de actividad, el panel ya es más bajo.
  it('si el panel encoge antes de que se avise el desplazamiento, no es que hayas subido', () => {
    render(panel(messages(19)));
    thread().scrollTop = thread().scrollHeight - VIEW;
    fireEvent.scroll(thread());
    view = 150;
    fireEvent.scroll(thread());
    expect(jump()).toBeNull();
    act(() => {
      panelResized();
    });
    expect(pending()).toBe(0);
  });

  it('subir a leer cuenta aunque el panel encoja en ese mismo momento', () => {
    render(panel(messages(19)));
    thread().scrollTop = 1_000;
    view = 150;
    fireEvent.scroll(thread());
    act(() => {
      panelResized();
    });
    expect(thread().scrollTop).toBe(1_000);
    expect(jump()?.textContent).toBe('Ir al último');
  });

  it('si al crecer el panel ya se ve el final, vuelve a seguir a lo nuevo', () => {
    const { rerender } = render(panel(messages(19)));
    scrollUp();
    view = thread().scrollHeight - thread().scrollTop;
    act(() => {
      panelResized();
    });
    expect(jump()).toBeNull();
    rerender(panel(messages(20)));
    expect(pending()).toBe(0);
  });

  it('si el texto crece al cargar su letra, el último mensaje sigue a la vista', () => {
    render(panel(messages(19)));
    thread().scrollTop = 1_000;
    act(() => {
      contentResized();
    });
    expect(pending()).toBe(0);
  });

  it('si has subido a leer, cambiar el alto de la ventana no te mueve', () => {
    render(panel(messages(19)));
    scrollUp();
    view = 200;
    act(() => {
      panelResized();
    });
    expect(thread().scrollTop).toBe(200);
  });

  it('si has subido a leer, una respuesta nueva no te mueve', () => {
    const { rerender } = render(panel(messages(19)));
    scrollUp();
    rerender(panel(messages(20)));
    expect(thread().scrollTop).toBe(200);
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
    expect(thread().scrollTop).toBe(200);
  });

  it('si el historial se vacía mientras lees, el que llegue después se abre por el final', () => {
    const { rerender } = render(panel(messages(19)));
    scrollUp();
    rerender(panel([]));
    rerender(panel(messages(12)));
    expect(pending()).toBe(0);
  });

  const jump = (): HTMLElement | null =>
    screen.queryByRole('button', { name: /Ir al último|mensajes? nuevos?/ });

  it('abajo no hay a dónde ir; al subir aparece «Ir al último» y te lleva', () => {
    render(panel(messages(19)));
    expect(jump()).toBeNull();
    scrollUp();
    expect(jump()?.textContent).toBe('Ir al último');

    fireEvent.click(screen.getByRole('button', { name: 'Ir al último' }));
    expect(pending()).toBe(0);
    expect(jump()).toBeNull();
    // El botón se va: quien lo pulsa con el teclado se queda en el hilo.
    expect(document.activeElement).toBe(thread());
  });

  it('cuenta lo que Shiro dice mientras lees, y lo olvida al bajar', () => {
    const { rerender } = render(panel(messages(19)));
    scrollUp();
    rerender(panel(messages(20)));
    expect(jump()?.textContent).toBe('1 mensaje nuevo');
    rerender(panel(messages(21)));
    expect(jump()?.textContent).toBe('2 mensajes nuevos');

    thread().scrollTop = thread().scrollHeight - VIEW;
    fireEvent.scroll(thread());
    expect(jump()).toBeNull();
    scrollUp();
    expect(jump()?.textContent).toBe('Ir al último');
  });

  it('una fila que crece abajo no se queda a medias: sigue a la vista', () => {
    const asked = { ...messages(19, 'user').at(-1)!, turnId: 't1' };
    const failed = { ...asked, failures: [{ reason: 'missing-key', tier: 'cloud' } as const] };
    const { rerender } = render(panel([asked], { pendingTurnIds: ['t1'] }));
    rerender(panel([failed], { pendingTurnIds: ['t1'] }));
    expect(pending()).toBe(0);
  });
});

describe('ChatPanel — cada mensaje', () => {
  const at = (hour: number, minute: number): string =>
    new Date(2026, 11, 25, hour, minute).toISOString();
  const said: CompanionMessage = {
    role: 'shiro',
    text: 'Tres cosas.',
    timestamp: at(21, 5),
    tier: 'local',
    emotion: 'neutral',
  };
  const row = (text: string): HTMLElement => {
    const item = screen.getByText(text).closest('li');
    if (item === null) throw new Error(`no hay una fila con «${text}»`);
    return item;
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 25, 23, 59, 0) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lleva su hora, y los días van aparte; a medianoche «Hoy» pasa a «Ayer»', () => {
    render(panel([said]));
    expect(within(row('Tres cosas.')).getByText('21:05').getAttribute('datetime')).toBe(
      said.timestamp,
    );
    expect(screen.getByText('Hoy')).toBeDefined();
    act(() => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(screen.queryByText('Hoy')).toBeNull();
    expect(screen.getByText('Ayer')).toBeDefined();
  });

  it('el que suena se marca', () => {
    render(panel([said, { ...said, text: 'Otra.' }], { subtitle: 'Tres cosas.' }));
    const marked = screen
      .getAllByRole('listitem')
      .filter((item) => item.getAttribute('aria-current') === 'true');
    expect(marked).toEqual([row('Tres cosas.')]);
    expect(row('Tres cosas.').querySelector('[data-mark="busy"]')).not.toBeNull();
  });

  it('copiar lo dice un momento, y también si no pudo', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(panel([said]));
    const copy = (name: string) => within(row('Tres cosas.')).getByRole('button', { name });
    await act(async () => {
      fireEvent.click(copy('Copiar'));
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith('Tres cosas.');
    expect(copy('Copiado')).toBeDefined();
    act(() => {
      vi.advanceTimersByTime(2_000);
    });

    writeText.mockRejectedValueOnce(new Error('sin permiso'));
    await act(async () => {
      fireEvent.click(copy('Copiar'));
      await Promise.resolve();
    });
    expect(copy('No pude copiar')).toBeDefined();
  });

  it('«Repetir en voz» está solo en los de Shiro, y si no puede dice por qué', () => {
    const repeat = vi.fn();
    const history: CompanionMessage[] = [{ ...said, role: 'user', text: 'hola' }, said];
    const { rerender } = render(panel(history, { actions: { repeat } }));
    expect(within(row('hola')).queryByRole('button', { name: 'Repetir en voz' })).toBeNull();
    const button = (): HTMLButtonElement =>
      within(row('Tres cosas.')).getByRole('button', { name: 'Repetir en voz' });
    fireEvent.click(button());
    expect(repeat).toHaveBeenCalledWith('Tres cosas.');

    rerender(panel(history, { actions: { repeat, repeatBlocked: 'Estoy silenciada.' } }));
    expect(button().disabled).toBe(true);
    expect(button().title).toBe('Estoy silenciada.');
  });

  it('una acción es una fila aparte, contada por ella', () => {
    const action = {
      toolId: 'fs:write',
      subject: 'notas/pendientes.md',
      ok: true,
      approved: true,
      timestamp: at(21, 1),
    };
    render(panel([{ ...said, role: 'user', text: 'apúntalo', actions: [action] }, said]));
    expect(row('notas/pendientes.md').textContent).toBe(
      'Escribí notas/pendientes.md · con tu permiso21:01',
    );
  });

  it('sin nada que enseñar, dice qué será esto', () => {
    render(panel([]));
    expect(screen.getByText('Lo que digamos se queda aquí y en mi memoria.')).toBeDefined();
  });

  it('el hilo no anuncia nada: lo nuevo lo lee el escenario', () => {
    render(panel([said]));
    expect(screen.getByRole('log', { name: 'Mensajes' }).getAttribute('aria-live')).toBe('off');
  });
});
