import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoticesSection } from '../src/screens/System/NoticesSection';

class FakeNotification {
  static permission: NotificationPermission = 'granted';
  static requestPermission = vi.fn<() => Promise<NotificationPermission>>();
  static instances: FakeNotification[] = [];

  close = vi.fn();
  onclick: (() => void) | null = null;

  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    FakeNotification.instances.push(this);
  }
}

beforeEach(() => {
  FakeNotification.permission = 'granted';
  FakeNotification.requestPermission.mockReset();
  FakeNotification.instances.length = 0;
  vi.stubGlobal('Notification', FakeNotification);
});

class UnavailableNotification {
  static permission: NotificationPermission = 'granted';

  constructor() {
    throw new Error('No disponible');
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const STORAGE_KEY = 'shiro:notices:desktop';
const checkboxName = 'Avisarme con una notificación del sistema';
const missingMessage = 'Falta el permiso de notificaciones: pulsa «Probar» para darlo.';
const blockedMessage =
  'Las notificaciones de esta app están bloqueadas en el sistema o en el navegador. Permítelas en sus ajustes y vuelve a activarlo.';

function checkbox(): HTMLElement {
  return screen.getByRole('checkbox', { name: checkboxName });
}

function testButton(): HTMLElement {
  return screen.getByRole('button', { name: 'Probar' });
}

function requestWith(permission: NotificationPermission): void {
  FakeNotification.permission = 'default';
  FakeNotification.requestPermission.mockImplementation(() => {
    FakeNotification.permission = permission;
    return Promise.resolve(permission);
  });
}

describe('NoticesSection', () => {
  it('deshabilita la casilla y avisa cuando la API no está disponible', () => {
    vi.stubGlobal('Notification', undefined);
    render(<NoticesSection />);

    expect(checkbox().matches(':disabled')).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(
      'Esta copia de la app no puede mostrar notificaciones.',
    );
  });

  it('pide permiso al marcar y guarda la preferencia si se concede', async () => {
    requestWith('granted');
    render(<NoticesSection />);
    fireEvent.click(checkbox());

    await waitFor(() => {
      expect(checkbox().matches(':checked')).toBe(true);
    });
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('true');
    expect(testButton().matches(':disabled')).toBe(false);
  });

  it('avisa del bloqueo y no activa la preferencia si se deniega el permiso', async () => {
    requestWith('denied');
    render(<NoticesSection />);
    fireEvent.click(checkbox());

    expect((await screen.findByRole('status')).textContent).toBe(blockedMessage);
    expect(checkbox().matches(':checked')).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('conserva la marca guardada si el sistema bloquea las notificaciones', () => {
    FakeNotification.permission = 'denied';
    localStorage.setItem(STORAGE_KEY, 'true');
    render(<NoticesSection />);

    expect(checkbox().matches(':checked')).toBe(true);
    expect(testButton().matches(':disabled')).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(blockedMessage);
  });

  it('una petición de permiso que no contesta no bloquea la casilla', () => {
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission.mockImplementation(() => new Promise(() => undefined));
    render(<NoticesSection />);
    fireEvent.click(checkbox());

    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(checkbox().matches(':disabled')).toBe(false);
    expect(checkbox().matches(':checked')).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('con la marca guardada y el permiso sin dar, lo dice y «Probar» lo pide', async () => {
    requestWith('granted');
    localStorage.setItem(STORAGE_KEY, 'true');
    render(<NoticesSection />);

    expect(checkbox().matches(':checked')).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(missingMessage);
    expect(testButton().matches(':disabled')).toBe(false);

    fireEvent.click(testButton());
    await waitFor(() => {
      expect(FakeNotification.instances).toHaveLength(1);
    });
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  it('si al probar no se da el permiso, no lo cuenta como un fallo', async () => {
    requestWith('default');
    localStorage.setItem(STORAGE_KEY, 'true');
    render(<NoticesSection />);
    fireEvent.click(testButton());

    await waitFor(() => {
      expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    });
    expect(FakeNotification.instances).toHaveLength(0);
    expect(screen.getAllByRole('status').map((status) => status.textContent)).toEqual([
      missingMessage,
    ]);
  });

  it('guarda false al desmarcar', () => {
    localStorage.setItem(STORAGE_KEY, 'true');
    render(<NoticesSection />);
    fireEvent.click(checkbox());

    expect(checkbox().matches(':checked')).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY)).toBe('false');
  });

  it('deshabilita la prueba con la preferencia apagada', () => {
    render(<NoticesSection />);

    expect(testButton().matches(':disabled')).toBe(true);
  });

  it('enseña la notificación de prueba', () => {
    localStorage.setItem(STORAGE_KEY, 'true');
    render(<NoticesSection />);
    fireEvent.click(testButton());

    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]).toMatchObject({
      title: 'Shiro',
      options: {
        body: 'Así te avisaré de un recordatorio.',
        tag: 'shiro-notice-test',
        requireInteraction: false,
      },
    });
  });

  it('avisa si falla la notificación de prueba', () => {
    vi.stubGlobal('Notification', UnavailableNotification);
    localStorage.setItem(STORAGE_KEY, 'true');
    render(<NoticesSection />);
    fireEvent.click(testButton());

    expect(screen.getByRole('status').textContent).toBe('No se pudo mostrar la notificación.');
  });

  it('avisa del modo público y permite probar la notificación', () => {
    localStorage.setItem(STORAGE_KEY, 'true');
    render(<NoticesSection hidden />);

    expect(screen.getByRole('status').textContent).toBe(
      'Hay un modo público puesto: ahora no sale ninguna.',
    );
    expect(testButton().matches(':disabled')).toBe(false);
    fireEvent.click(testButton());
    expect(FakeNotification.instances).toHaveLength(1);
  });
});
