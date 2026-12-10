/**
 * Lee del sistema, en Windows, lo que necesita el sentido del equipo (SE-1,
 * ADR 0038): el ejecutable de la ventana que está delante y cuánto hace de la
 * última pulsación o movimiento. Nada más: ni el título de la ventana, ni lo
 * que hay en ella, ni qué se pulsó.
 *
 * Lo hace con llamadas nativas dentro del propio servidor (koffi), sin ningún
 * proceso auxiliar. La nota del 2026-12-10 del ADR 0038 dice por qué y cuánto
 * cuesta.
 *
 * La librería se carga al arrancar el sentido y no al importar este archivo:
 * con el sentido apagado, o fuera de Windows, no se toca. Es una dependencia
 * opcional: si no está instalada, el sentido no arranca y el servidor sigue.
 */
import type { ComputerReader, ComputerReading } from '@proyecto-shiro/core/node';

/** Lo que se le pregunta al sistema. Los tests ponen uno de mentira. */
export interface WindowsApi {
  /** `undefined` sin ventana delante; `''` si la hay y el sistema no deja leer de qué programa es. */
  foregroundExecutable(): string | undefined;
  /** Milisegundos desde la última pulsación o movimiento. */
  idleMs(): number;
}

/** Las llamadas de verdad. Lo que añade es para poder probarlas sin ventana delante. */
export interface NativeWindowsApi extends WindowsApi {
  /** La ruta del ejecutable de un proceso; `''` si el sistema no deja leerla. */
  executableOf(pid: number): string;
}

/** Lo poco de koffi que se usa. Así el servidor compila aunque no esté instalada. */
interface NativeLibrary {
  func(prototype: string): unknown;
}
interface Koffi {
  load(path: string): NativeLibrary;
}

/** Permiso mínimo para preguntar el ejecutable de un proceso. */
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
/** La ruta más larga que da el sistema, en caracteres. */
const PATH_CHARS = 32_768;
// Con el nombre en una variable, quien empaqueta el servidor no intenta meter
// la librería nativa dentro: se resuelve al arrancar el sentido.
const KOFFI = 'koffi';

let loaded: Promise<NativeWindowsApi> | undefined;

async function bind(): Promise<NativeWindowsApi> {
  const { default: koffi } = (await import(KOFFI)) as { default: Koffi };
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  // Un puntero llega como un valor opaco, o `null` si es nulo. Un BOOL del
  // sistema es un entero: se declara `int` y vale lo que no sea cero.
  const getForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()') as () => unknown;
  const getWindowThreadProcessId = user32.func(
    'uint32 __stdcall GetWindowThreadProcessId(void* window, _Out_ uint32* pid)',
  ) as (window: unknown, pid: number[]) => number;
  // LASTINPUTINFO son dos enteros de 32 bits: su tamaño y el instante de la última entrada.
  const getLastInputInfo = user32.func('int __stdcall GetLastInputInfo(_Inout_ uint32* info)') as (
    info: Uint32Array,
  ) => number;
  const getTickCount = kernel32.func('uint32 __stdcall GetTickCount()') as () => number;
  const openProcess = kernel32.func(
    'void* __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)',
  ) as (access: number, inherit: number, pid: number) => unknown;
  const closeHandle = kernel32.func('int __stdcall CloseHandle(void* handle)') as (
    handle: unknown,
  ) => number;
  const queryFullProcessImageName = kernel32.func(
    'int __stdcall QueryFullProcessImageNameW(void* process, uint32 flags, _Out_ uint16* name, _Inout_ uint32* size)',
  ) as (process: unknown, flags: number, name: Uint16Array, size: number[]) => number;

  // Uno para todas las lecturas: las llamadas son síncronas y van de una en una.
  const name = new Uint16Array(PATH_CHARS);

  function executableOf(pid: number): string {
    const process = openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    // Hay programas que el sistema no deja abrir: los protegidos, los de otro usuario.
    if (process === null) return '';
    try {
      const size = [name.length];
      if (queryFullProcessImageName(process, 0, name, size) === 0) return '';
      const length = Math.min(Math.max(size[0] ?? 0, 0), name.length);
      return Buffer.from(name.buffer, name.byteOffset, length * 2).toString('utf16le');
    } finally {
      closeHandle(process);
    }
  }

  return {
    executableOf,
    foregroundExecutable() {
      const window = getForegroundWindow();
      if (window === null) return undefined;
      const pid = [0];
      // Da cero si la ventana se cerró entre una llamada y la otra: ya no hay ninguna.
      if (getWindowThreadProcessId(window, pid) === 0) return undefined;
      return executableOf(pid[0] ?? 0);
    },
    idleMs() {
      const info = new Uint32Array([8, 0]);
      if (getLastInputInfo(info) === 0) throw new Error('el sistema no dio la última entrada');
      // El contador del sistema da la vuelta cada 49,7 días: la resta es de 32 bits.
      // Se lee después de la última entrada, así que nunca va por detrás de ella.
      return (getTickCount() - (info[1] ?? 0)) >>> 0;
    },
  };
}

/** Enlaza las llamadas una vez por proceso. Si falla, la siguiente vez lo vuelve a intentar. */
export function loadWindowsApi(): Promise<NativeWindowsApi> {
  loaded ??= bind().catch((err: unknown) => {
    loaded = undefined;
    throw err;
  });
  return loaded;
}

export interface WindowsComputerReaderOptions {
  /** Para los tests. Sin ella, `process.platform`. */
  platform?: NodeJS.Platform;
  /** Para los tests. Sin ella, las llamadas de verdad. */
  load?: () => Promise<WindowsApi>;
}

/**
 * El lector de verdad del sentido del equipo. Los mensajes de sus errores no
 * llevan el ejecutable ni nada de la ventana.
 */
export function createWindowsComputerReader({
  platform = process.platform,
  load = loadWindowsApi,
}: WindowsComputerReaderOptions = {}): ComputerReader {
  let api: WindowsApi | undefined;
  // Cambia con cada arranque y cada parada: un arranque que acaba tarde lo nota.
  let generation = 0;

  return {
    async start(signal) {
      signal.throwIfAborted();
      if (platform !== 'win32') throw new Error('el sentido del equipo solo sabe leer en Windows');
      generation += 1;
      const mine = generation;
      let bound: WindowsApi;
      try {
        bound = await load();
      } catch (err) {
        // El error de la librería puede traer rutas de dónde está instalado el
        // servidor: va como causa, que solo se ve en el registro de depuración.
        throw new Error('no se pudieron enlazar las llamadas del sistema', { cause: err });
      }
      signal.throwIfAborted();
      if (mine !== generation) throw new Error('el lector del equipo se paró mientras arrancaba');
      api = bound;
    },
    read(signal): Promise<ComputerReading> {
      try {
        signal.throwIfAborted();
        if (api === undefined) throw new Error('el lector del equipo no está arrancado');
        return Promise.resolve({ executable: api.foregroundExecutable(), idleMs: api.idleMs() });
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error('falló el lector del equipo'));
      }
    },
    stop() {
      // No hay nada que soltar: las librerías del sistema siguen en el proceso.
      generation += 1;
      api = undefined;
      return Promise.resolve();
    },
  };
}
