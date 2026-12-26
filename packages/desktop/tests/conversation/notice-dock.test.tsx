/**
 * La zona de actividad al pie del hilo (RD-5): qué avisos salen, qué se puede
 * hacer con cada uno y qué se ve con el historial plegado o en otra pantalla.
 * Con la app entera y un servidor de mentira en el bus.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type LastBackupInfo,
} from '@proyecto-shiro/core';
import { App } from '../../src/App';

vi.mock('../../src/components/Avatar', () => ({ Avatar: () => <div data-testid="avatar" /> }));
const tauri = vi.hoisted(() => ({
  downloadAndInstall: vi.fn<() => Promise<void>>(),
  relaunch: vi.fn(() => Promise.resolve()),
}));
vi.mock('@tauri-apps/plugin-updater', () => ({
  check: () => Promise.resolve({ version: '0.3.0', downloadAndInstall: tauri.downloadAndInstall }),
}));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: tauri.relaunch }));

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
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const daysAgo = (days: number): LastBackupInfo => {
  const at = new Date(Date.now() - days * 86_400_000).toISOString();
  return { at, complete: true, lastCompleteAt: at };
};

function mount() {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  const checks = vi.fn();
  bus.on('system:health-check', checks);
  render(<App bus={bus} />);
  const emit = <K extends keyof EventMap>(event: K, payload: EventMap[K]): Promise<void> =>
    act(() => bus.emit(event, payload));
  return {
    checks,
    emit,
    /** El informe de salud, con la última copia que diga la prueba. */
    health: (lastBackup?: LastBackupInfo) =>
      emit('system:health', {
        services: { ollama: 'ok', letta: 'ok', whisper: 'ok' },
        secrets: { anthropic: true, elevenlabs: true, gemini: true },
        checkedAt: new Date().toISOString(),
        ...(lastBackup !== undefined && { lastBackup }),
      }),
    working: (phase: EventMap['selfdev:progress']['phase'], message?: string) =>
      emit('selfdev:progress', { sessionId: 's1', topic: 'los enlaces', phase, message }),
    finished: (done: Omit<EventMap['selfdev:done'], 'sessionId' | 'topic'>) =>
      emit('selfdev:done', { sessionId: 's1', topic: 'los enlaces', ...done }),
  };
}

const dock = (): HTMLElement | null => screen.queryByRole('region', { name: 'Actividad' });
const inDock = () => {
  const zone = dock();
  if (zone === null) throw new Error('no hay zona de actividad');
  return within(zone);
};
const titles = (): (string | null)[] =>
  inDock()
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);

it('sin nada que contar no hay zona, y con algo va al pie del historial', async () => {
  const { health, working } = mount();
  await health(daysAgo(1));
  expect(dock()).toBeNull();

  await working('setup');
  expect(screen.getByRole('complementary', { name: 'Historial' }).lastElementChild).toBe(dock());
});

describe('cambio propio', () => {
  it.each([
    ['setup', 'Paso 1 de 5 · Preparo mi copia del código'],
    ['generating', 'Paso 2 de 5 · Escribo el cambio'],
    ['eval', 'Paso 3 de 5 · Paso las comprobaciones'],
    ['fixing', 'Paso 4 de 5 · Corrijo lo que ha fallado'],
    ['pr', 'Paso 5 de 5 · Abro el PR, si me das permiso'],
  ] as const)('en la fase %s dice «%s»', async (phase, step) => {
    const { working } = mount();
    await working(phase);
    expect(titles()).toEqual(['Cambio propio en curso']);
    expect(inDock().getByText('Estoy con «los enlaces».')).toBeDefined();
    expect(inDock().getByText(step)).toBeDefined();
  });

  it('el detalle que manda el servidor va detrás del paso', async () => {
    const { working } = mount();
    await working('fixing', 'intento de corrección 2');
    expect(inDock().getByText(/Corrijo lo que ha fallado · intento de corrección 2/)).toBeDefined();
  });

  it('al acabar bien lleva al PR y se puede quitar', async () => {
    const { working, finished } = mount();
    await working('pr');
    await finished({ ok: true, prUrl: 'https://github.com/o/r/pull/42' });
    expect(titles()).toEqual(['Cambio propio listo']);
    expect(inDock().getByRole('link', { name: 'Ver el PR' }).getAttribute('href')).toBe(
      'https://github.com/o/r/pull/42',
    );
    fireEvent.click(inDock().getByRole('button', { name: 'Cerrar' }));
    expect(dock()).toBeNull();
  });

  it('si el PR vino sin enlace, da la rama', async () => {
    const { finished } = mount();
    await finished({ ok: true, branch: 'shiro/los-enlaces' });
    expect(inDock().queryByRole('link')).toBeNull();
    expect(inDock().getByText('shiro/los-enlaces')).toBeDefined();
  });

  it('si no lo termina, dice por qué', async () => {
    const { finished } = mount();
    await finished({ ok: false, reason: 'Terminé sin cambios que proponer.' });
    expect(titles()).toEqual(['Cambio propio sin terminar']);
    expect(inDock().getByText('Terminé sin cambios que proponer.')).toBeDefined();
  });
});

describe('versión nueva', () => {
  beforeEach(() => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
  });

  it('la ofrece, y «Luego» la quita', async () => {
    mount();
    await waitFor(() => {
      expect(titles()).toEqual(['Versión 0.3.0']);
    });
    fireEvent.click(inDock().getByRole('button', { name: 'Luego' }));
    expect(dock()).toBeNull();
  });

  it('mientras la baja no deja pedirla otra vez; si falla, dice qué pasó y deja reintentar', async () => {
    let fail = (_: string): void => undefined;
    let finish = (): void => undefined;
    tauri.downloadAndInstall
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Actualizar y reiniciar' }));
    expect(inDock().getByText('La estoy instalando. Al terminar me reinicio.')).toBeDefined();
    expect(inDock().queryByRole('button')).toBeNull();

    await act(async () => {
      fail('firma no válida');
      await Promise.resolve();
    });
    expect(titles()).toEqual(['No pude actualizarme']);
    expect(inDock().getByText('firma no válida').tagName).toBe('CODE');
    fireEvent.click(inDock().getByRole('button', { name: 'Reintentar' }));
    expect(titles()).toEqual(['Versión 0.3.0']);
    expect(inDock().queryByRole('button')).toBeNull();
    expect(tauri.downloadAndInstall).toHaveBeenCalledTimes(2);
    expect(tauri.relaunch).not.toHaveBeenCalled();
    finish();
    await waitFor(() => {
      expect(tauri.relaunch).toHaveBeenCalledTimes(1);
    });
  });
});

describe('copia atrasada', () => {
  it('dice cuántos días hace y copia la orden', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...window.navigator, clipboard: { writeText } });
    const { health } = mount();
    await health(daysAgo(16));
    expect(titles()).toEqual(['Copia atrasada']);
    expect(inDock().getByText(/Hace 16 días que no hay copia de mi memoria/)).toBeDefined();
    fireEvent.click(inDock().getByRole('button', { name: 'Copiar la orden' }));
    expect(writeText).toHaveBeenCalledWith('npm run backup');
    expect(await inDock().findByRole('button', { name: 'Copiado' })).toBeDefined();
  });

  it('sin ninguna copia lo dice; sin informe todavía, no afirma nada', async () => {
    const { health } = mount();
    expect(dock()).toBeNull();
    await health();
    expect(titles()).toEqual(['Sin copia']);
    // Una anotación ilegible llega igual: lo que sabe es que no la tiene anotada.
    expect(inDock().getByText(/No tengo anotada ninguna copia/)).toBeDefined();
  });

  // Sin esa opción, la orden copia la memoria de desarrollo y sale bien.
  it('con la app instalada, la orden es la que copia su memoria', async () => {
    vi.stubEnv('PROD', true);
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    const { health } = mount();
    await health();
    expect(inDock().getByText('npm run backup -- -Installed')).toBeDefined();
  });

  it('a medianoche pregunta antes de darla por atrasada', async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 26, 23, 0) });
    const { health, checks } = mount();
    const old = daysAgo(13.98);
    await health(old);
    checks.mockClear();
    act(() => {
      vi.advanceTimersByTime(2 * 3_600_000);
    });
    expect(checks).toHaveBeenCalledTimes(1);
    expect(dock()).toBeNull();
    await health(old);
    expect(titles()).toEqual(['Copia atrasada']);
  });

  it('una fecha del futuro no se cree', async () => {
    const { health } = mount();
    await health(daysAgo(-30));
    expect(inDock().getByText(/tiene una fecha del futuro/)).toBeDefined();
  });

  it('al volver a la ventana pregunta otra vez, y con la copia hecha se quita solo', async () => {
    const { health, checks } = mount();
    await health(daysAgo(16));
    checks.mockClear();
    const comeBack = (): void => {
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
    };
    comeBack();
    // Hasta que contesta no pregunta otra vez.
    comeBack();
    expect(checks).toHaveBeenCalledTimes(1);
    await health(daysAgo(16));
    comeBack();
    expect(checks).toHaveBeenCalledTimes(2);

    await health(daysAgo(0));
    expect(dock()).toBeNull();
    comeBack();
    expect(checks).toHaveBeenCalledTimes(2);
  });

  it('«Luego» vale para esa copia: el mismo informe no lo vuelve a sacar', async () => {
    const { health } = mount();
    const old = daysAgo(16);
    await health(old);
    fireEvent.click(inDock().getByRole('button', { name: 'Luego' }));
    await health({ ...old });
    expect(dock()).toBeNull();
  });
});

describe('con el teclado', () => {
  const toggle = (): HTMLElement => screen.getByRole('button', { name: /Cerrar chat/ });

  it('al quitar un aviso el foco se queda en la zona; con el último, en el botón del historial', async () => {
    const { health, finished } = mount();
    await health();
    await finished({ ok: true, branch: 'shiro/los-enlaces' });
    fireEvent.click(inDock().getByRole('button', { name: 'Cerrar' }));
    expect(document.activeElement).toBe(dock());
    fireEvent.click(inDock().getByRole('button', { name: 'Luego' }));
    expect(document.activeElement).toBe(toggle());
  });

  it('también si el aviso se quita solo con el foco dentro', async () => {
    const { health } = mount();
    await health();
    inDock().getByRole('button', { name: 'Copiar la orden' }).focus();
    await health(daysAgo(0));
    expect(dock()).toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it('si se quita solo y quedan otros, el foco se queda en la zona', async () => {
    const { health, working } = mount();
    await health();
    await working('eval');
    inDock().getByRole('button', { name: 'Copiar la orden' }).focus();
    await health(daysAgo(0));
    expect(titles()).toEqual(['Cambio propio en curso']);
    expect(document.activeElement).toBe(dock());
  });

  it('si el foco estaba en otro sitio, no lo mueve', async () => {
    const { health } = mount();
    await health();
    screen.getByRole('textbox').focus();
    await health(daysAgo(0));
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
  });

  it('cada botón dice de qué aviso es', async () => {
    const { health } = mount();
    await health();
    for (const button of inDock().getAllByRole('button')) {
      expect(
        document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent,
      ).toBe('Sin copia');
    }
  });
});

describe('dónde se ve', () => {
  it('con el historial plegado dice cuántos hay, y abre el historial', async () => {
    const { health, working } = mount();
    await health();
    await working('eval');
    fireEvent.click(screen.getByRole('button', { name: /Cerrar chat/ }));
    expect(inDock().queryByRole('heading')).toBeNull();
    fireEvent.click(inDock().getByRole('button', { name: '2 avisos' }));
    expect(titles()).toEqual(['Cambio propio en curso', 'Sin copia']);
    expect(document.activeElement).toBe(dock());
  });

  it('en otra pantalla lo marca «Conversación», y al volver siguen ahí', async () => {
    const { health } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Sistema' }));
    await health();
    expect(dock()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Conversación, 1 aviso' }));
    expect(titles()).toEqual(['Sin copia']);
    expect(screen.getByRole('button', { name: 'Conversación' })).toBeDefined();
  });

  it('con el menú oculto lo marcan los tres cuadrados que lo abren', async () => {
    const { health } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Sistema' }));
    await health();
    fireEvent.click(screen.getByRole('button', { name: 'Menú' }));
    fireEvent.click(screen.getByRole('button', { name: 'Menú, 1 aviso en Conversación' }));
    expect(screen.getByRole('button', { name: 'Menú' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Conversación, 1 aviso' })).toBeDefined();
  });

  it('un lector de pantalla lo oye esté donde esté', async () => {
    const { working, finished } = mount();
    const announcer = document.querySelector('[data-dock-announcer]');
    expect(announcer?.getAttribute('aria-live')).toBe('polite');
    fireEvent.click(screen.getByRole('button', { name: 'Shiro' }));
    await working('eval');
    expect(announcer?.textContent).toBe(
      'Cambio propio en curso. Estoy con «los enlaces». Paso 3 de 5 · Paso las comprobaciones',
    );
    await finished({ ok: false, reason: 'Terminé sin cambios que proponer.' });
    expect(announcer?.textContent).toContain('Terminé sin cambios que proponer.');
  });
});
