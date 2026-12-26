/**
 * Navegación de tres destinos y cabecera común (RD-2): qué hay en la barra
 * lateral, qué apartados tiene cada destino y qué se conserva al cambiar.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';

vi.mock('../src/components/Avatar', () => ({ Avatar: () => <div data-testid="avatar" /> }));

import { App } from '../src/App';
import { TabbedPage } from '../src/layout';

function rail(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Secciones' });
}

function go(destination: string): void {
  fireEvent.click(within(rail()).getByRole('button', { name: destination }));
}

function openTab(name: string): void {
  fireEvent.click(screen.getByRole('button', { name }));
}

function makeBus(): EventBus<EventMap> {
  return new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
}

/** Lo que diría el servidor. */
async function serverSays<K extends keyof EventMap>(
  bus: EventBus<EventMap>,
  event: K,
  payload: EventMap[K],
): Promise<void> {
  await act(async () => {
    await bus.emit(event, payload);
  });
}

/** Los tres cuadrados de la marca, que ocultan y sacan el menú. */
function menuToggle(): HTMLElement {
  return screen.getByRole('button', { name: 'Menú' });
}

/** El botón marcado como página actual dentro de una navegación. */
function current(nav: HTMLElement): string[] {
  return within(nav)
    .getAllByRole('button')
    .filter((button) => button.getAttribute('aria-current') === 'page')
    .map((button) => button.textContent ?? '');
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Navegación', () => {
  it('la barra lateral lleva tres destinos y el sitio del overlay, que aún no se puede pulsar', () => {
    render(<App />);
    const names = within(rail())
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(names).toEqual(['Conversación', 'Shiro', 'Sistema', 'Overlay']);
    expect(
      within(rail()).getByRole<HTMLButtonElement>('button', {
        name: 'Modo overlay: todavía no existe',
      }).disabled,
    ).toBe(true);
    expect(current(rail())).toEqual(['Conversación']);
  });

  it('la cabecera dice el destino y es el único título de primer nivel en todos los apartados', () => {
    render(<App />);
    const title = (): string[] =>
      screen.getAllByRole('heading', { level: 1 }).map((heading) => heading.textContent ?? '');

    expect(title()).toEqual(['Conversación']);
    go('Shiro');
    expect(title()).toEqual(['Shiro']);
    openTab('Aspecto');
    expect(title()).toEqual(['Shiro']);
    go('Sistema');
    for (const tab of ['Estado', 'Claves', 'Módulos y ajustes']) {
      openTab(tab);
      expect(title()).toEqual(['Sistema']);
    }
  });

  it('Shiro reúne la ficha del personaje y el aspecto', () => {
    render(<App />);
    go('Shiro');
    const tabs = screen.getByRole('navigation', { name: 'Apartados de Shiro' });
    expect(current(tabs)).toEqual(['Ficha']);
    expect(screen.getByRole('heading', { name: 'Personalidad' })).toBeDefined();
    expect(screen.queryByTestId('avatar')).toBeNull();

    openTab('Aspecto');
    expect(current(tabs)).toEqual(['Aspecto']);
    expect(screen.getByTestId('avatar')).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Personalidad' })).toBeNull();
  });

  it('Sistema reparte en tres apartados lo que había en Setup y en Módulos', () => {
    render(<App />);
    go('Sistema');
    const tabs = screen.getByRole('navigation', { name: 'Apartados de Sistema' });
    const headings = (): string[] =>
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent ?? '');

    expect(current(tabs)).toEqual(['Estado']);
    expect(headings()).toEqual(['Servicios externos']);
    openTab('Claves');
    expect(headings()).toEqual(['API keys']);
    openTab('Módulos y ajustes');
    expect(headings()).toEqual([
      'Modo de actividad',
      'Iniciativa',
      'Avisos',
      'Apuntes',
      'Sentidos',
      'Directo',
      'Memoria',
      'Módulos',
      'Atajos de teclado',
    ]);
  });

  it('cada destino recuerda el apartado en el que estaba', () => {
    render(<App />);
    go('Sistema');
    openTab('Módulos y ajustes');
    go('Shiro');
    openTab('Aspecto');
    go('Conversación');

    go('Sistema');
    expect(screen.getByRole('heading', { name: 'Iniciativa' })).toBeDefined();
    go('Shiro');
    expect(screen.getByTestId('avatar')).toBeDefined();
  });

  it('un mensaje a medio escribir sigue ahí al volver, y al enviarlo se va', () => {
    render(<App />);
    const field = (): HTMLTextAreaElement => screen.getByRole('textbox');
    fireEvent.change(field(), { target: { value: 'te decía que' } });
    go('Sistema');
    go('Conversación');
    expect(field().value).toBe('te decía que');

    fireEvent.keyDown(field(), { key: 'Enter' });
    go('Shiro');
    go('Conversación');
    expect(field().value).toBe('');
  });

  it('lo que hay a medio escribir en privado no se ve con un modo público, y vuelve al quitarlo', async () => {
    const bus = makeBus();
    render(<App bus={bus} />);
    const field = (): HTMLTextAreaElement => screen.getByRole('textbox');
    const write = (value: string): void => {
      fireEvent.change(field(), { target: { value } });
    };
    const mode = (activity: 'streaming' | 'none'): Promise<void> =>
      serverSays(bus, 'presence:changed', {
        state: 'awake',
        reason: 'asked',
        activity,
        scope: activity === 'none' ? 'private' : 'public',
        userId: 'me',
      });
    write('es privado');
    await mode('streaming');
    expect(field().value).toBe('');
    write('hola, chat');

    // También si el modo cambia mirando otra pantalla.
    go('Sistema');
    await mode('none');
    go('Conversación');
    expect(field().value).toBe('es privado');
    await mode('streaming');
    expect(field().value).toBe('hola, chat');
  });

  it('«Revisar la clave», en un turno que falló, lleva a Sistema → Claves', async () => {
    const bus = makeBus();
    render(<App bus={bus} />);
    await serverSays(bus, 'user:message', { text: 'hola', userId: 'me', messageId: 'm1' });
    const turn = { userId: 'me', turnId: 't1' };
    await serverSays(bus, 'turn:accepted', { ...turn, origin: 'user', messageId: 'm1' });
    await serverSays(bus, 'llm:failed', { ...turn, reason: 'auth', tier: 'cloud' });
    openTab('Revisar la clave');
    expect(screen.getByRole('heading', { name: 'API keys' })).toBeDefined();
  });

  it('una clave a medio escribir sigue ahí al mirar otro apartado de Sistema', () => {
    render(<App />);
    go('Sistema');
    openTab('Claves');
    const field = (): HTMLInputElement =>
      screen.getByPlaceholderText<HTMLInputElement>(/ANTHROPIC_API_KEY/);
    fireEvent.change(field(), { target: { value: 'a-medias' } });
    openTab('Estado');
    openTab('Claves');
    expect(field().value).toBe('a-medias');
  });

  it('el borrado de la memoria que se confirma mirando otro apartado se ve al volver', async () => {
    const bus = makeBus();
    render(<App bus={bus} />);
    go('Sistema');
    openTab('Módulos y ajustes');
    openTab('Borrar lo de hoy');
    await serverSays(bus, 'memory:clear-previewed', {
      scope: 'today',
      count: 3,
      token: 'ficha-1',
      expiresAt: '2026-12-24T20:32:00.000Z',
      userId: 'default',
    });
    openTab('Borrar 3 turnos');

    openTab('Estado');
    await serverSays(bus, 'memory:cleared', {
      scope: 'today',
      deleted: 3,
      lettaPending: false,
      userId: 'default',
    });
    openTab('Módulos y ajustes');
    expect(screen.getByText(/Borrados 3 turnos/)).toBeDefined();
  });

  it('un apunte que se está borrando no se puede volver a pedir tras mirar otro apartado', async () => {
    const bus = makeBus();
    const requests: string[] = [];
    bus.on('notes:delete', (request) => {
      requests.push(request.id);
    });
    render(<App bus={bus} />);
    await serverSays(bus, 'notes:reported', {
      notes: [
        {
          id: 'n1',
          text: 'Examen',
          kind: 'topic',
          state: 'open',
          yearly: false,
          importance: 'normal',
          sourceIds: [],
          createdAt: '2026-12-08T10:00:00.000Z',
          updatedAt: '2026-12-08T10:00:00.000Z',
          raiseCount: 0,
        },
      ],
      userId: 'default',
    });
    go('Sistema');
    openTab('Módulos y ajustes');
    openTab('Borrar el apunte: Examen');
    openTab('Claves');
    openTab('Módulos y ajustes');
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Borrar el apunte: Examen' }).disabled,
    ).toBe(true);
    expect(requests).toEqual(['n1']);
  });

  it('de los tres apartados de Sistema solo se ve, y solo se puede recorrer, el abierto', () => {
    render(<App />);
    go('Sistema');
    // Los otros dos siguen montados, pero ocultos: fuera del foco y del lector.
    expect(screen.queryByRole('heading', { name: 'API keys' })).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'API keys', hidden: true }).closest('[hidden]'),
    ).not.toBeNull();
  });

  it('cada apartado empieza arriba, sin montar otra vez lo que comparten', () => {
    const page = (active: 'a' | 'b'): JSX.Element => (
      <TabbedPage
        label="Apartados"
        tabs={[
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ]}
        active={active}
        onChange={() => undefined}
      >
        <p role="alert">Aviso común</p>
      </TabbedPage>
    );
    const { rerender } = render(page('a'));
    const alert = screen.getByRole('alert');
    const body = alert.parentElement;
    if (body === null) throw new Error('el aviso no tiene contenedor');
    body.scrollTop = 300;

    rerender(page('b'));
    // El mismo nodo: un aviso montado de nuevo se leería otra vez en voz alta.
    expect(screen.getByRole('alert')).toBe(alert);
    expect(alert.parentElement?.scrollTop).toBe(0);
  });

  it('los tres cuadrados ocultan el menú y lo vuelven a sacar donde estaba', () => {
    render(<App />);
    go('Shiro');
    const toggle = menuToggle();
    expect(toggle.querySelector('[data-mark="brand"]')).not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    toggle.focus();
    fireEvent.click(toggle);
    expect(screen.queryByRole('navigation', { name: 'Secciones' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Shiro');
    // El mismo botón: quien lo pulsa con el teclado no pierde el foco.
    expect(menuToggle()).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(current(rail())).toEqual(['Shiro']);
  });

  it('el menú oculto sigue oculto al volver a abrir la app', () => {
    const first = render(<App />);
    fireEvent.click(menuToggle());
    first.unmount();

    const second = render(<App />);
    expect(screen.queryByRole('navigation', { name: 'Secciones' })).toBeNull();
    fireEvent.click(menuToggle());
    second.unmount();

    render(<App />);
    expect(rail()).toBeDefined();
  });

  it('las etiquetas de la cabecera se ven en los tres destinos', async () => {
    const bus = makeBus();
    render(<App bus={bus} />);
    await serverSays(bus, 'presence:changed', {
      state: 'awake',
      activity: 'gaming',
      reason: 'activity',
      scope: 'private',
      userId: 'me',
    });
    for (const destination of ['Conversación', 'Shiro', 'Sistema']) {
      go(destination);
      const header = screen.getByRole('heading', { level: 1 }).closest('header');
      if (header === null) throw new Error('el título no está en la cabecera');
      expect(within(header).getByText('Jugando')).toBeDefined();
    }
  });
});
