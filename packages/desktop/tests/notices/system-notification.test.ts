import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  notificationAccess,
  requestNotificationAccess,
  showSystemNotification,
} from '../../src/notices/system-notification';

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const notice = { id: 'aviso-1', title: 'Shiro', body: 'Riega la planta.', sticky: true };

describe('notificationAccess', () => {
  it('detecta si la API no está disponible', async () => {
    vi.stubGlobal('Notification', undefined);
    expect(notificationAccess()).toBe('unsupported');
    await expect(requestNotificationAccess()).resolves.toBe('unsupported');
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
  });

  it.each<NotificationPermission>(['granted', 'denied', 'default'])(
    'lee el permiso %s',
    (permission) => {
      FakeNotification.permission = permission;
      expect(notificationAccess()).toBe(permission);
    },
  );
});

describe('requestNotificationAccess', () => {
  it.each<NotificationPermission>(['granted', 'denied'])(
    'con %s devuelve el acceso sin pedir permiso',
    async (permission) => {
      FakeNotification.permission = permission;
      await expect(requestNotificationAccess()).resolves.toBe(permission);
      expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    },
  );

  it('pide permiso con acceso default', async () => {
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission.mockResolvedValue('granted');

    await expect(requestNotificationAccess()).resolves.toBe('granted');
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('devuelve el acceso vigente si falla la petición', async () => {
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission.mockImplementation(() => {
      FakeNotification.permission = 'denied';
      return Promise.reject(new Error('No disponible'));
    });

    await expect(requestNotificationAccess()).resolves.toBe('denied');
  });
});

describe('showSystemNotification', () => {
  it('crea la notificación con su texto, etiqueta y persistencia', () => {
    expect(showSystemNotification(notice)).toBe(true);
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]).toMatchObject({
      title: 'Shiro',
      options: { body: 'Riega la planta.', tag: 'aviso-1', requireInteraction: true },
    });
  });

  it('devuelve false y no crea nada si falta el permiso', () => {
    FakeNotification.permission = 'denied';
    expect(showSystemNotification(notice)).toBe(false);
    expect(FakeNotification.instances).toHaveLength(0);
  });

  it('devuelve false si falla el constructor', () => {
    vi.stubGlobal('Notification', UnavailableNotification);
    expect(showSystemNotification(notice)).toBe(false);
  });

  it('al hacer clic enfoca la ventana y cierra la notificación', () => {
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    showSystemNotification(notice);
    const notification = FakeNotification.instances[0];
    notification?.onclick?.();

    expect(focus).toHaveBeenCalledTimes(1);
    expect(notification?.close).toHaveBeenCalledTimes(1);
  });

  it('si no puede enfocar la ventana, cierra la notificación y no lanza', () => {
    vi.spyOn(window, 'focus').mockImplementation(() => {
      throw new Error('sin ventana');
    });
    showSystemNotification(notice);
    const notification = FakeNotification.instances[0];

    expect(() => notification?.onclick?.()).not.toThrow();
    expect(notification?.close).toHaveBeenCalledTimes(1);
  });
});
