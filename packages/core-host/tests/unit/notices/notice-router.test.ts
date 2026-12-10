import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, NOTICE_TEXT_MAX, type EventMap } from '@proyecto-shiro/core';
import { parseNoticesConfig, type NoticesSettings } from '@proyecto-shiro/core/node';
import { createNoticeRouter, type NoticeRequest } from '../../../src/notices/notice-router.js';
import { makeLogger } from '../../helpers/pipeline-fakes.js';

const request: NoticeRequest = {
  importance: 'normal',
  text: 'Oye, toca sacar la pizza.',
  discreet: 'Tienes un recordatorio.',
  turnId: 'turno-1',
};

describe('createNoticeRouter', () => {
  let bus: EventBus<EventMap>;
  let seen: EventMap['notice:raised'][];
  let warn: ReturnType<typeof vi.fn>;
  let info: ReturnType<typeof vi.fn>;
  let hidden: boolean;

  beforeEach(() => {
    bus = new EventBus<EventMap>({ logger: makeLogger() });
    seen = [];
    hidden = false;
    bus.on('notice:raised', (event) => {
      seen.push(event);
    });
  });

  function router(desktop: Partial<NoticesSettings['desktop']> = {}, onBus = bus) {
    const logger = makeLogger();
    const child = makeLogger();
    warn = vi.spyOn(child, 'warn') as unknown as ReturnType<typeof vi.fn>;
    info = vi.spyOn(child, 'info') as unknown as ReturnType<typeof vi.fn>;
    vi.spyOn(logger, 'child').mockReturnValue(child);
    return createNoticeRouter({
      bus: onBus,
      settings: parseNoticesConfig({ desktop }),
      hidden: () => hidden,
      userId: 'me',
      logger,
      newId: () => 'aviso-1',
    });
  }

  it('pide la notificación del sistema con lo que se dijo en el chat', async () => {
    router().raise(request);
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    expect(seen[0]).toStrictEqual({
      id: 'aviso-1',
      importance: 'normal',
      channel: 'desktop',
      text: 'Oye, toca sacar la pizza.',
      turnId: 'turno-1',
      userId: 'me',
    });
  });

  it('sin turno, el evento no lleva turnId', async () => {
    const { turnId: _turnId, ...rest } = request;
    router().raise(rest);
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    expect(seen[0]).not.toHaveProperty('turnId');
  });

  it.each([
    { min: 'low', importance: 'low', raised: true },
    { min: 'normal', importance: 'low', raised: false },
    { min: 'normal', importance: 'normal', raised: true },
    { min: 'normal', importance: 'high', raised: true },
    { min: 'high', importance: 'normal', raised: false },
    { min: 'high', importance: 'high', raised: true },
  ] as const)(
    'con el mínimo en $min, un aviso $importance sale: $raised',
    async ({ min, importance, raised }) => {
      router({ min_importance: min }).raise({ ...request, importance });
      await Promise.resolve();
      expect(seen).toHaveLength(raised ? 1 : 0);
    },
  );

  it('con la vía apagada no pide nada, ni lo importante', async () => {
    router({ enabled: false }).raise({ ...request, importance: 'high' });
    await Promise.resolve();
    expect(seen).toEqual([]);
    expect(info).not.toHaveBeenCalled();
  });

  it('con un modo público puesto no pide nada', async () => {
    hidden = true;
    router().raise({ ...request, importance: 'high' });
    await Promise.resolve();
    expect(seen).toEqual([]);
  });

  it('sin el texto en la notificación, dice solo que hay un aviso', async () => {
    router({ show_text: false }).raise(request);
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    expect(seen[0]?.text).toBe('Tienes un recordatorio.');
  });

  it('deja el texto en una línea y lo recorta', async () => {
    router().raise({ ...request, text: `Uno.\n\nDos.\t${'x'.repeat(NOTICE_TEXT_MAX * 2)}` });
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    const text = seen[0]?.text ?? '';
    expect(text.startsWith('Uno. Dos. xxx')).toBe(true);
    expect([...text]).toHaveLength(NOTICE_TEXT_MAX);
  });

  it('no pide un aviso sin texto', async () => {
    router().raise({ ...request, text: ' \n ' });
    await Promise.resolve();
    expect(seen).toEqual([]);
  });

  it('no deja el texto del aviso en el registro', async () => {
    router().raise(request);
    await vi.waitFor(() => {
      expect(seen).toHaveLength(1);
    });
    expect(info).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(info.mock.calls)).not.toContain('pizza');
  });

  it('si el bus falla, avisa en el registro y no lanza', async () => {
    const emit = vi.fn<EventBus<EventMap>['emit']>().mockRejectedValue(new Error('bus caído'));
    const broken = { emit } as unknown as EventBus<EventMap>;
    expect(() => {
      router({}, broken).raise(request);
    }).not.toThrow();
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledTimes(1);
    });
    expect(warn).toHaveBeenCalledWith(
      'no se pudo pedir el aviso a los clientes',
      expect.objectContaining({ id: 'aviso-1' }),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('pizza');
  });

  it('si el bus lanza al emitir, avisa en el registro y no lanza', () => {
    const emit = vi.fn<EventBus<EventMap>['emit']>(() => {
      throw new Error('bus roto');
    });
    const broken = { emit } as unknown as EventBus<EventMap>;
    expect(() => {
      router({}, broken).raise(request);
    }).not.toThrow();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'no se pudo pedir el aviso a los clientes',
      expect.objectContaining({ id: 'aviso-1' }),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('pizza');
  });

  it('si no se puede saber si hay un modo público, no pide nada ni lanza', () => {
    const logger = makeLogger();
    const child = makeLogger();
    const warned = vi.spyOn(child, 'warn');
    vi.spyOn(logger, 'child').mockReturnValue(child);
    const broken = createNoticeRouter({
      bus,
      settings: parseNoticesConfig(undefined),
      hidden: () => {
        throw new Error('sin modo');
      },
      userId: 'me',
      logger,
    });
    expect(() => {
      broken.raise(request);
    }).not.toThrow();
    expect(seen).toEqual([]);
    expect(warned).toHaveBeenCalledTimes(1);
  });
});
