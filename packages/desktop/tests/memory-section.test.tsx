/**
 * Sección Memoria de Sistema (P-11b): pedir que se borre lo de hoy, lo de la
 * última semana o todo. Dos pasos: el recuento y la confirmación.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type IEventBus,
} from '@proyecto-shiro/core';
import { MemorySection } from '../src/screens/System/MemorySection';

function makeBus(): IEventBus<EventMap> {
  return new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
}

function setup(connected = true) {
  const bus = makeBus();
  const previews: EventMap['memory:clear-preview'][] = [];
  const confirms: EventMap['memory:clear'][] = [];
  bus.on('memory:clear-preview', (p) => {
    previews.push(p);
  });
  bus.on('memory:clear', (p) => {
    confirms.push(p);
  });
  const view = render(<MemorySection bus={bus} connected={connected} />);
  const disconnect = (): void => {
    view.rerender(<MemorySection bus={bus} connected={false} />);
  };
  return { bus, previews, confirms, disconnect };
}

/** Lo que contestaría el servidor. */
async function serverSays<K extends keyof EventMap>(
  bus: IEventBus<EventMap>,
  event: K,
  payload: EventMap[K],
): Promise<void> {
  await act(async () => {
    await bus.emit(event, payload);
  });
}

function previewed(
  over: Partial<EventMap['memory:clear-previewed']> = {},
): EventMap['memory:clear-previewed'] {
  return {
    scope: 'today',
    count: 24,
    since: '2026-11-28T05:00:00.000Z',
    token: 'ficha-1',
    expiresAt: '2026-11-28T20:32:00.000Z',
    userId: 'default',
    ...over,
  };
}

function click(name: RegExp): void {
  fireEvent.click(screen.getByRole('button', { name }));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('MemorySection', () => {
  it('ofrece borrar lo de hoy, la última semana o todo', () => {
    setup();
    expect(screen.getByRole('button', { name: /Borrar lo de hoy/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /Borrar la última semana/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /Borrar todo/ })).toBeDefined();
  });

  it('al pulsar pide el recuento; no pide borrar nada', () => {
    const { previews, confirms } = setup();

    click(/Borrar lo de hoy/);

    expect(previews).toEqual([{ scope: 'today', userId: 'me' }]);
    expect(confirms).toEqual([]);
    expect(screen.getByRole('status').textContent).toMatch(/Contando/);
  });

  it('con el recuento enseña cuántos turnos son y pide confirmar, con el foco en Cancelar', async () => {
    const { bus, confirms } = setup();
    click(/Borrar lo de hoy/);

    await serverSays(bus, 'memory:clear-previewed', previewed());

    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toMatch(/24 turnos/);
    expect(dialog.textContent).toMatch(/de hoy/);
    // Lo que el dueño tiene que saber antes de confirmar.
    expect(dialog.textContent).toMatch(/no se puede deshacer/i);
    expect(dialog.textContent).toMatch(/copias de seguridad/);
    // El recuento es de ahora: lo que se diga hasta confirmar también cae.
    expect(dialog.textContent).toMatch(/antes de confirmar/);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Cancelar/ }));
    expect(confirms).toEqual([]);
  });

  it('al confirmar manda la ficha del recuento y, cuando el servidor lo dice, que se borró', async () => {
    const { bus, confirms } = setup();
    click(/Borrar lo de hoy/);
    await serverSays(bus, 'memory:clear-previewed', previewed());

    click(/Borrar 24 turnos/);

    expect(confirms).toEqual([{ token: 'ficha-1', userId: 'me' }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/Borrando/);

    await serverSays(bus, 'memory:cleared', {
      scope: 'today',
      deleted: 24,
      since: '2026-11-28T05:00:00.000Z',
      lettaPending: false,
      userId: 'default',
    });

    expect(screen.getByRole('status').textContent).toMatch(/Borrados 24 turnos/);
    expect(screen.getByRole('status').textContent).not.toMatch(/Letta/);
  });

  it('cancelar cierra la confirmación sin mandar nada', async () => {
    const { bus, confirms } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));

    click(/Cancelar/);

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(confirms).toEqual([]);
  });

  it('si no hay nada que borrar, lo dice y no ofrece confirmar', async () => {
    const { bus } = setup();
    click(/Borrar lo de hoy/);

    await serverSays(bus, 'memory:clear-previewed', previewed({ count: 0 }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/No hay nada que borrar/);
  });

  it('si no hay nada que borrar, se puede pedir otro alcance', async () => {
    const { bus, previews } = setup();
    click(/Borrar lo de hoy/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ count: 0 }));

    click(/Borrar todo/);

    expect(previews).toEqual([
      { scope: 'today', userId: 'me' },
      { scope: 'all', userId: 'me' },
    ]);
  });

  it('si el servidor no confirma el borrado, lo dice en vez de quedarse borrando', async () => {
    const { bus } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));
    vi.useFakeTimers();
    click(/Borrar 300 turnos/);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(screen.getByRole('alert').textContent).toMatch(/no confirmó/);
    // No se sabe si se borró: se puede volver a pedir el recuento.
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Borrar todo/ }).disabled).toBe(
      false,
    );
  });

  it('una confirmación que llega tarde se enseña igual', async () => {
    const { bus } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));
    vi.useFakeTimers();
    click(/Borrar 300 turnos/);
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    vi.useRealTimers();

    await serverSays(bus, 'memory:cleared', {
      scope: 'all',
      deleted: 300,
      lettaPending: false,
      userId: 'default',
    });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/Borrados 300 turnos/);
  });

  it('un solo turno se dice en singular', async () => {
    const { bus } = setup();
    click(/Borrar lo de hoy/);

    await serverSays(bus, 'memory:clear-previewed', previewed({ count: 1 }));

    expect(screen.getByRole('button', { name: /Borrar 1 turno$/ })).toBeDefined();
  });

  it('un recuento de otro alcance no abre la confirmación', async () => {
    const { bus } = setup();
    click(/Borrar lo de hoy/);

    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));

    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('si en Letta aún no se ha aplicado, lo dice', async () => {
    const { bus } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));
    click(/Borrar 300 turnos/);

    await serverSays(bus, 'memory:cleared', {
      scope: 'all',
      deleted: 300,
      lettaPending: true,
      userId: 'default',
    });

    expect(screen.getByRole('status').textContent).toMatch(/Letta/);
  });

  it.each([
    ['expired', /dos minutos/],
    ['unknown-token', /ya no valía/],
    ['failed', /No se pudo borrar/],
  ] as const)('si el servidor lo rechaza por «%s», dice qué hacer', async (reason, text) => {
    const { bus } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));
    click(/Borrar 300 turnos/);

    await serverSays(bus, 'memory:clear-rejected', { reason, userId: 'default' });

    expect(screen.getByRole('alert').textContent).toMatch(text);
  });

  it('sin conexión no deja pedirlo', () => {
    const { previews } = setup(false);
    const button = screen.getByRole('button', { name: /Borrar lo de hoy/ });

    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(previews).toEqual([]);
  });

  it('si el servidor no contesta al recuento, lo dice en vez de quedarse contando', () => {
    vi.useFakeTimers();
    setup();
    click(/Borrar lo de hoy/);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });

    expect(screen.getByRole('alert').textContent).toMatch(/no contestó/);
  });

  it('si la conexión se cae mientras se cuenta, dice que no se ha borrado nada', () => {
    const { disconnect } = setup();
    click(/Borrar lo de hoy/);

    disconnect();

    expect(screen.getByRole('alert').textContent).toMatch(/No se ha borrado nada/);
  });

  it('si la conexión se cae después de confirmar, dice que no se sabe si se borró', async () => {
    const { bus, disconnect } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));
    click(/Borrar 300 turnos/);

    disconnect();

    expect(screen.getByRole('alert').textContent).toMatch(/no se sabe/);
  });

  it('si la conexión se cae con la confirmación abierta, confirmar no manda nada y lo dice', async () => {
    const { bus, confirms, disconnect } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));
    disconnect();

    click(/Borrar 300 turnos/);

    expect(confirms).toEqual([]);
    expect(screen.getByRole('alert').textContent).toMatch(/No se ha borrado nada/);
  });

  it('la confirmación de un borrado de otro alcance no es la de esta pantalla', async () => {
    const { bus } = setup();
    click(/Borrar lo de hoy/);
    await serverSays(bus, 'memory:clear-previewed', previewed());
    click(/Borrar 24 turnos/);

    await serverSays(bus, 'memory:cleared', {
      scope: 'all',
      deleted: 300,
      lettaPending: false,
      userId: 'default',
    });

    expect(screen.getByRole('status').textContent).toMatch(/Borrando/);
  });

  it('si el recuento se rechaza por un modo público, lo dice en vez de quedarse contando', async () => {
    const { bus } = setup();
    click(/Borrar lo de hoy/);

    await serverSays(bus, 'memory:clear-rejected', { reason: 'public-mode', userId: 'default' });

    expect(screen.getByRole('alert').textContent).toMatch(/Con un modo público puesto no se borra/);
  });

  it('mientras se cuenta, un rechazo de otra cosa no enseña ningún error', async () => {
    const { bus } = setup();
    click(/Borrar lo de hoy/);

    await serverSays(bus, 'memory:clear-rejected', { reason: 'expired', userId: 'default' });

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('un rechazo que no es de esta pantalla no enseña ningún error', async () => {
    const { bus } = setup();

    await serverSays(bus, 'memory:clear-rejected', { reason: 'expired', userId: 'default' });

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Escape cancela la confirmación', async () => {
    const { bus, confirms } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));

    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(confirms).toEqual([]);
  });

  it('al cerrar la confirmación el foco vuelve al botón que la abrió', async () => {
    const { bus } = setup();
    click(/Borrar todo/);
    await serverSays(bus, 'memory:clear-previewed', previewed({ scope: 'all', count: 300 }));

    click(/Cancelar/);

    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Borrar todo/ }));
  });

  it('un borrado que pidió otro cliente no cambia nada aquí', async () => {
    const { bus } = setup();

    await serverSays(bus, 'memory:cleared', {
      scope: 'all',
      deleted: 10,
      lettaPending: false,
      userId: 'default',
    });

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
