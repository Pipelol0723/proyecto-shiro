/**
 * Navegación de tres destinos y cabecera común (RD-2): qué hay en la barra
 * lateral, qué apartados tiene cada destino y qué se conserva al cambiar.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';

vi.mock('../src/components/Avatar', () => ({ Avatar: () => <div data-testid="avatar" /> }));

import { App } from '../src/App';

function rail(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Secciones' });
}

function go(destination: string): void {
  fireEvent.click(within(rail()).getByRole('button', { name: destination }));
}

function openTab(name: string): void {
  fireEvent.click(screen.getByRole('button', { name }));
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

  it('las etiquetas de la cabecera se ven en los tres destinos', async () => {
    const bus = new EventBus<EventMap>({
      logger: new Logger('error', { module: 'test' }),
      transports: [new InProcessTransport()],
    });
    render(<App bus={bus} />);
    await act(async () => {
      await bus.emit('presence:changed', {
        state: 'awake',
        activity: 'gaming',
        reason: 'activity',
        scope: 'private',
        userId: 'me',
      });
    });
    for (const destination of ['Conversación', 'Shiro', 'Sistema']) {
      go(destination);
      expect(within(screen.getByRole('banner')).getByText('Jugando')).toBeDefined();
    }
  });
});
