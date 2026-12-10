import { describe, expect, it, vi } from 'vitest';
import type { AudioFlow, AudioSession } from '@proyecto-shiro/core/node';
import {
  createWindowsAudioReader,
  guidBytes,
  loadWindowsAudioApi,
  type WindowsAudioApi,
} from '../../../src/senses/windows-audio-reader.js';

const live = new AbortController().signal;
const aborted = AbortSignal.abort();

const PLAYING: AudioSession[] = [{ executable: 'C:\\Apps\\Spotify.exe', level: 0.4 }];
const TALKING: AudioSession[] = [{ executable: 'C:\\Apps\\Discord.exe' }];

function fakeApi(
  activeSessions: WindowsAudioApi['activeSessions'] = (flow) =>
    flow === 'output' ? PLAYING : TALKING,
): WindowsAudioApi {
  return { activeSessions };
}

function readerWith(api: WindowsAudioApi = fakeApi()) {
  const load = vi.fn(() => Promise.resolve(api));
  return { load, reader: createWindowsAudioReader({ platform: 'win32', load }) };
}

describe('createWindowsAudioReader', () => {
  it('no carga nada al crearse: solo al arrancar', async () => {
    const { load, reader } = readerWith();
    expect(load).not.toHaveBeenCalled();
    await reader.start(live);
    expect(load).toHaveBeenCalledOnce();
  });

  it('da lo que suena y quién tiene un micrófono abierto, cada cosa por su dirección', async () => {
    const { reader } = readerWith();
    await reader.start(live);
    await expect(reader.read('output', live)).resolves.toStrictEqual(PLAYING);
    await expect(reader.read('input', live)).resolves.toStrictEqual(TALKING);
  });

  it.each(['linux', 'darwin'] as const)('en %s no arranca ni carga nada', async (platform) => {
    const load = vi.fn(() => Promise.resolve(fakeApi()));
    const reader = createWindowsAudioReader({ platform, load });
    await expect(reader.start(live)).rejects.toThrow('solo se sabe leer en Windows');
    expect(load).not.toHaveBeenCalled();
    await expect(reader.read('output', live)).rejects.toThrow('no está arrancado');
  });

  it('no arranca con la señal ya abortada', async () => {
    const { load, reader } = readerWith();
    await expect(reader.start(aborted)).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
    await expect(reader.read('output', live)).rejects.toThrow('no está arrancado');
  });

  it('si la señal se aborta mientras carga, no queda arrancado', async () => {
    const controller = new AbortController();
    const load = vi.fn(() => {
      controller.abort();
      return Promise.resolve(fakeApi());
    });
    const reader = createWindowsAudioReader({ platform: 'win32', load });
    await expect(reader.start(controller.signal)).rejects.toThrow();
    await expect(reader.read('output', live)).rejects.toThrow('no está arrancado');
  });

  it('si la librería no carga, falla el arranque y se puede reintentar', async () => {
    const missing = new Error('Cannot find package koffi imported from C:/Users/alguien/shiro');
    const load = vi
      .fn<() => Promise<WindowsAudioApi>>()
      .mockRejectedValueOnce(missing)
      .mockResolvedValue(fakeApi());
    const reader = createWindowsAudioReader({ platform: 'win32', load });
    // El mensaje no arrastra el de la librería, que puede traer rutas del equipo.
    const failure = await reader.start(live).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(
      'no se pudieron enlazar las llamadas de audio del sistema',
    );
    expect((failure as Error).cause).toBe(missing);
    await expect(reader.read('output', live)).rejects.toThrow('no está arrancado');
    await reader.start(live);
    await expect(reader.read('output', live)).resolves.toStrictEqual(PLAYING);
  });

  it('no lee con la señal abortada ni después de parar', async () => {
    const activeSessions = vi.fn(() => PLAYING);
    const { reader } = readerWith(fakeApi(activeSessions));
    await reader.start(live);
    await expect(reader.read('output', aborted)).rejects.toThrow();
    await reader.stop();
    await reader.stop();
    await expect(reader.read('output', live)).rejects.toThrow('no está arrancado');
    expect(activeSessions).not.toHaveBeenCalled();
  });

  it('un fallo del sistema al leer rechaza la lectura', async () => {
    const { reader } = readerWith(
      fakeApi(() => {
        throw new Error('ningún dispositivo de audio se dejó mirar');
      }),
    );
    await reader.start(live);
    await expect(reader.read('input', live)).rejects.toThrow('se dejó mirar');
  });

  it('si se para mientras arranca, no queda arrancado', async () => {
    let finish: (api: WindowsAudioApi) => void = () => undefined;
    const load = vi.fn(
      () =>
        new Promise<WindowsAudioApi>((resolve) => {
          finish = resolve;
        }),
    );
    const reader = createWindowsAudioReader({ platform: 'win32', load });
    const starting = reader.start(live);
    await reader.stop();
    finish(fakeApi());
    await expect(starting).rejects.toThrow('se paró mientras arrancaba');
    await expect(reader.read('output', live)).rejects.toThrow('no está arrancado');
  });

  it('si el sistema lanza algo que no es un error, la lectura rechaza con uno suyo', async () => {
    const { reader } = readerWith(
      fakeApi(() => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- es el caso que se prueba
        throw 'C:\\Apps\\Privado.exe';
      }),
    );
    await reader.start(live);
    const failure = await reader.read('output', live).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(Error);
    // Lo lanzado podía llevar un ejecutable: no pasa al mensaje.
    expect((failure as Error).message).toBe('falló el lector de audio');
  });

  it('al sistema solo le llega una de las dos direcciones, y nada más', async () => {
    const activeSessions = vi.fn((_flow: AudioFlow) => PLAYING);
    const { reader } = readerWith(fakeApi(activeSessions));
    expect(Object.keys(reader).sort()).toStrictEqual(['read', 'start', 'stop']);
    await reader.start(live);
    const loose = reader as unknown as {
      read(flow: unknown, signal: AbortSignal, ...extra: unknown[]): Promise<unknown>;
    };
    await loose.read('output', live, 'C:\\otro.exe', { pid: 4 });
    expect(activeSessions).toHaveBeenCalledOnce();
    expect(activeSessions).toHaveBeenCalledWith('output');
    for (const flow of ['both', 'toString', '', 1, undefined]) {
      await expect(loose.read(flow, live)).rejects.toThrow('dirección de audio desconocida');
    }
    expect(activeSessions).toHaveBeenCalledOnce();
  });
});

describe('guidBytes', () => {
  it('ordena los bytes como los espera el sistema', () => {
    expect(guidBytes('00112233-4455-6677-8899-AABBCCDDEEFF').toString('hex')).toBe(
      '33221100554477668899aabbccddeeff',
    );
  });

  it.each(['', '0011', '00112233-4455-6677-8899-AABBCCDDEEFF00'])('rechaza %j', (text) => {
    expect(() => guidBytes(text)).toThrow('16 bytes');
  });
});

/** Por qué una lista no es la que el lector promete. Vacío si lo es. */
function sessionProblems(flow: AudioFlow, sessions: readonly AudioSession[]): string[] {
  return sessions.flatMap(({ executable, level }, index) => {
    const where = `${flow}[${String(index)}]`;
    if (typeof executable !== 'string') return [`${where}: el ejecutable no es texto`];
    if (flow === 'input') return level === undefined ? [] : [`${where}: trae nivel`];
    const valid = typeof level === 'number' && level >= 0 && level <= 1;
    return valid ? [] : [`${where}: el nivel no está entre 0 y 1`];
  });
}

// Si aquí la librería no carga, estos tests fallan a propósito: Windows es el
// único sitio donde se comprueba que las llamadas de verdad enlazan.
// GitHub Actions pone CI=true; ahí el equipo no tiene con qué sonar.
const IN_CI = process.env.CI !== undefined && process.env.CI !== '';

describe.runIf(process.platform === 'win32')('las llamadas de audio de verdad, en Windows', () => {
  it('enlaza una sola vez', async () => {
    const api = await loadWindowsAudioApi();
    expect(await loadWindowsAudioApi()).toBe(api);
  });

  it.each(['output', 'input'] as const)('mira %s sin romper el proceso', async (flow) => {
    const api = await loadWindowsAudioApi();
    // El equipo del CI no tiene servicio de audio y puede negarse: ahí vale un
    // error limpio. En un equipo de desarrollo el audio de Windows tiene que
    // contestar: si lanza, es que una de las llamadas está mal puesta.
    let problems: string[];
    try {
      problems = sessionProblems(flow, api.activeSessions(flow));
    } catch (err) {
      const tolerated = IN_CI && err instanceof Error;
      problems = tolerated ? [] : [`el audio de Windows no contestó: ${String(err)}`];
    }
    expect(problems).toStrictEqual([]);
  });

  it('leer muchas veces seguidas no deja nada abierto que lo impida', async () => {
    const api = await loadWindowsAudioApi();
    const read = () => {
      try {
        return api.activeSessions('output').length;
      } catch {
        return -1;
      }
    };
    const first = read() >= 0;
    for (let i = 0; i < 50; i += 1) read();
    expect(read() >= 0).toBe(first);
    // Fuera del CI, además, tiene que haber contestado.
    if (!IN_CI) expect(first).toBe(true);
  });

  it('el lector de verdad arranca, lee y para', async () => {
    const reader = createWindowsAudioReader();
    await reader.start(live);
    await reader.read('input', live).catch(() => undefined);
    await reader.stop();
    await expect(reader.read('input', live)).rejects.toThrow('no está arrancado');
  });
});
