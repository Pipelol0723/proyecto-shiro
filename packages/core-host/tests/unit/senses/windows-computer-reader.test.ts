import { win32 } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createWindowsComputerReader,
  loadWindowsApi,
  type WindowsApi,
} from '../../../src/senses/windows-computer-reader.js';

const live = new AbortController().signal;
const aborted = AbortSignal.abort();

function fakeApi(overrides: Partial<WindowsApi> = {}): WindowsApi {
  return {
    foregroundExecutable: () => 'C:\\Apps\\Code.exe',
    idleMs: () => 1_500,
    ...overrides,
  };
}

function readerWith(api: WindowsApi = fakeApi()) {
  const load = vi.fn(() => Promise.resolve(api));
  return { load, reader: createWindowsComputerReader({ platform: 'win32', load }) };
}

describe('createWindowsComputerReader', () => {
  it('no carga nada al crearse: solo al arrancar', async () => {
    const { load, reader } = readerWith();
    expect(load).not.toHaveBeenCalled();
    await reader.start(live);
    expect(load).toHaveBeenCalledOnce();
  });

  it('da el ejecutable de delante y el tiempo sin actividad', async () => {
    const { reader } = readerWith();
    await reader.start(live);
    await expect(reader.read(live)).resolves.toStrictEqual({
      executable: 'C:\\Apps\\Code.exe',
      idleMs: 1_500,
    });
  });

  it.each([undefined, ''])('pasa tal cual un ejecutable %j', async (executable) => {
    const { reader } = readerWith(fakeApi({ foregroundExecutable: () => executable }));
    await reader.start(live);
    await expect(reader.read(live)).resolves.toMatchObject({ executable });
  });

  it.each(['linux', 'darwin'] as const)('en %s no arranca ni carga nada', async (platform) => {
    const load = vi.fn(() => Promise.resolve(fakeApi()));
    const reader = createWindowsComputerReader({ platform, load });
    await expect(reader.start(live)).rejects.toThrow('solo sabe leer en Windows');
    expect(load).not.toHaveBeenCalled();
    await expect(reader.read(live)).rejects.toThrow('no está arrancado');
  });

  it('no arranca con la señal ya abortada', async () => {
    const { load, reader } = readerWith();
    await expect(reader.start(aborted)).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
    await expect(reader.read(live)).rejects.toThrow('no está arrancado');
  });

  it('si la señal se aborta mientras carga, no queda arrancado', async () => {
    const controller = new AbortController();
    const load = vi.fn(() => {
      controller.abort();
      return Promise.resolve(fakeApi());
    });
    const reader = createWindowsComputerReader({ platform: 'win32', load });
    await expect(reader.start(controller.signal)).rejects.toThrow();
    await expect(reader.read(live)).rejects.toThrow('no está arrancado');
  });

  it('si la librería no carga, falla el arranque y se puede reintentar', async () => {
    const missing = new Error('Cannot find package koffi imported from C:/Users/alguien/shiro');
    const load = vi
      .fn<() => Promise<WindowsApi>>()
      .mockRejectedValueOnce(missing)
      .mockResolvedValue(fakeApi());
    const reader = createWindowsComputerReader({ platform: 'win32', load });
    // El mensaje no arrastra el de la librería, que puede traer rutas del equipo.
    const failure = await reader.start(live).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('no se pudieron enlazar las llamadas del sistema');
    expect((failure as Error).cause).toBe(missing);
    await expect(reader.read(live)).rejects.toThrow('no está arrancado');
    await reader.start(live);
    await expect(reader.read(live)).resolves.toMatchObject({ idleMs: 1_500 });
  });

  it('no lee con la señal abortada ni después de parar', async () => {
    const { reader } = readerWith();
    await reader.start(live);
    await expect(reader.read(aborted)).rejects.toThrow();
    await reader.stop();
    await reader.stop();
    await expect(reader.read(live)).rejects.toThrow('no está arrancado');
  });

  it('un fallo del sistema al leer rechaza la lectura', async () => {
    const { reader } = readerWith(
      fakeApi({
        idleMs: () => {
          throw new Error('el sistema no dio la última entrada');
        },
      }),
    );
    await reader.start(live);
    await expect(reader.read(live)).rejects.toThrow('última entrada');
  });

  it('si se para mientras arranca, no queda arrancado', async () => {
    let finish: (api: WindowsApi) => void = () => undefined;
    const load = vi.fn(
      () =>
        new Promise<WindowsApi>((resolve) => {
          finish = resolve;
        }),
    );
    const reader = createWindowsComputerReader({ platform: 'win32', load });
    const starting = reader.start(live);
    await reader.stop();
    finish(fakeApi());
    await expect(starting).rejects.toThrow('se paró mientras arrancaba');
    await expect(reader.read(live)).rejects.toThrow('no está arrancado');
  });

  it('si el sistema lanza algo que no es un error, la lectura rechaza con uno suyo', async () => {
    const { reader } = readerWith(
      fakeApi({
        foregroundExecutable: () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- es el caso que se prueba
          throw 'C:\\Apps\\Privado.exe';
        },
      }),
    );
    await reader.start(live);
    const failure = await reader.read(live).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(Error);
    // Lo lanzado podía llevar el ejecutable: no pasa al mensaje.
    expect((failure as Error).message).toBe('falló el lector del equipo');
  });

  it('nada de lo que le llega de fuera pasa a las llamadas del sistema', async () => {
    const foregroundExecutable = vi.fn(() => 'C:\\Apps\\Code.exe');
    const idleMs = vi.fn(() => 0);
    const { reader } = readerWith({ foregroundExecutable, idleMs });
    expect(Object.keys(reader).sort()).toStrictEqual(['read', 'start', 'stop']);
    await reader.start(live);
    // Aunque alguien le pase algo de más, al sistema se le pregunta sin argumentos.
    const loose = reader as unknown as {
      read(signal: AbortSignal, ...extra: unknown[]): Promise<unknown>;
    };
    await loose.read(live, 'C:\\otro.exe', { pid: 4 });
    expect(foregroundExecutable).toHaveBeenCalledWith();
    expect(idleMs).toHaveBeenCalledWith();
  });
});

// Si aquí la librería no carga, estos tests fallan a propósito: Windows es el
// único sistema donde el sentido funciona, y conviene enterarse.
describe.runIf(process.platform === 'win32')('las llamadas de verdad, en Windows', () => {
  it('da la ruta del ejecutable de un proceso: la de este mismo', async () => {
    // No necesita ventana delante, que en el CI no la hay.
    const api = await loadWindowsApi();
    const executable = api.executableOf(process.pid);
    expect(win32.isAbsolute(executable)).toBe(true);
    expect(win32.basename(executable).toLowerCase()).toBe(
      win32.basename(process.execPath).toLowerCase(),
    );
  });

  it('de un proceso que no existe da un texto vacío, sin lanzar', async () => {
    const api = await loadWindowsApi();
    expect(api.executableOf(0xffff_fffc)).toBe('');
  });

  it('enlaza una sola vez y lee sin lanzar', async () => {
    const api = await loadWindowsApi();
    expect(await loadWindowsApi()).toBe(api);
    const executable = api.foregroundExecutable();
    // Sin sesión de escritorio no hay ventana delante: vale `undefined`.
    expect(executable === undefined || typeof executable === 'string').toBe(true);
    const idle = api.idleMs();
    expect(Number.isInteger(idle) && idle >= 0).toBe(true);
  });

  it('el lector de verdad arranca, lee y para', async () => {
    const reader = createWindowsComputerReader();
    await reader.start(live);
    const reading = await reader.read(live);
    expect(Number.isFinite(reading.idleMs)).toBe(true);
    await reader.stop();
  });
});
