import { act, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BusProvider } from '../../src/bus-context';
import { writeNoticesEnabled } from '../../src/notices/notice-preference';
import { SystemNotices } from '../../src/notices/SystemNotices';
import { CompanionProvider } from '../../src/state/companion-context';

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

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const notice: EventMap['notice:raised'] = {
  id: 'aviso-1',
  importance: 'normal',
  channel: 'desktop',
  text: 'Riega la planta.',
  userId: 'me',
};

function setup() {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  // En modo estricto React monta dos veces: un aviso sigue saliendo una sola vez.
  render(
    <StrictMode>
      <BusProvider bus={bus}>
        <CompanionProvider>
          <SystemNotices />
        </CompanionProvider>
      </BusProvider>
    </StrictMode>,
  );
  return bus;
}

describe('SystemNotices', () => {
  it('lee la preferencia en cada aviso y solo avisa cuando está activa', async () => {
    const bus = setup();
    await act(async () => {
      await bus.emit('notice:raised', notice);
    });
    expect(FakeNotification.instances).toHaveLength(0);

    writeNoticesEnabled(true);
    await act(async () => {
      await bus.emit('notice:raised', notice);
    });
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]).toMatchObject({
      title: 'Shiro',
      options: { body: notice.text, tag: notice.id, requireInteraction: false },
    });

    writeNoticesEnabled(false);
    await act(async () => {
      await bus.emit('notice:raised', notice);
    });
    expect(FakeNotification.instances).toHaveLength(1);
  });

  it('pide que un aviso de importancia alta se quede en pantalla', async () => {
    writeNoticesEnabled(true);
    const bus = setup();

    await act(async () => {
      await bus.emit('notice:raised', { ...notice, importance: 'high' });
    });

    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]).toMatchObject({
      options: { requireInteraction: true },
    });
  });

  it('descarta un evento mal formado', async () => {
    writeNoticesEnabled(true);
    const bus = setup();

    await act(async () => {
      // @ts-expect-error El bus puede recibir texto de un tipo que no vale.
      await bus.emit('notice:raised', { ...notice, text: 42 });
    });

    expect(FakeNotification.instances).toHaveLength(0);
  });

  it('no avisa sin permiso', async () => {
    FakeNotification.permission = 'default';
    writeNoticesEnabled(true);
    const bus = setup();

    await act(async () => {
      await bus.emit('notice:raised', notice);
    });

    expect(FakeNotification.instances).toHaveLength(0);
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
  });

  it('no avisa con un modo público puesto', async () => {
    writeNoticesEnabled(true);
    const bus = setup();

    await act(async () => {
      await bus.emit('presence:changed', {
        state: 'awake',
        activity: 'streaming',
        scope: 'public',
        reason: 'activity',
        userId: 'me',
      });
    });
    await act(async () => {
      await bus.emit('notice:raised', notice);
    });

    expect(FakeNotification.instances).toHaveLength(0);
  });
});
