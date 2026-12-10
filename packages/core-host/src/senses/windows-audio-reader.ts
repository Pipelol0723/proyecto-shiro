/**
 * Lee del sistema, en Windows, qué programas tienen audio en marcha (SE-3,
 * ADR 0038): los que suenan por alguna salida y los que tienen un micrófono
 * abierto. De los que suenan, además, el nivel de ese instante.
 *
 * Nada más: ni lo que suena, ni lo que entra por un micrófono, ni su nivel,
 * ni el título de nada. Es lo que enseña el mezclador de volumen de Windows.
 *
 * Como el lector del equipo, usa llamadas nativas dentro del propio servidor
 * (koffi), sin proceso auxiliar, y la librería se carga al arrancar el
 * sentido. Aquí las llamadas son de COM: un objeto es un puntero a una tabla
 * de funciones y se llama a cada función por su posición en la tabla. Las
 * posiciones son las de las cabeceras de Windows (`mmdeviceapi.h`,
 * `audiopolicy.h` y `endpointvolume.h`) y no cambian entre versiones.
 */
import type { AudioFlow, AudioReader, AudioSession } from '@proyecto-shiro/core/node';
import { loadWindowsApi } from './windows-computer-reader.js';

/** Lo que se le pregunta al sistema. Los tests ponen uno de mentira. */
export interface WindowsAudioApi {
  /**
   * Los programas con un flujo en marcha en esa dirección. Lanza si el
   * sistema no deja mirar; un dispositivo o un flujo que desaparece mientras
   * se mira, se salta.
   *
   * Es una llamada que no se puede cortar: si el servicio de audio de
   * Windows se cuelga, el servidor espera con ella.
   */
  activeSessions(flow: AudioFlow): AudioSession[];
}

/** Un puntero, como lo da koffi. */
type Pointer = bigint;

/** Lo poco de koffi que se usa. Así el servidor compila aunque no esté instalada. */
interface Koffi {
  load(path: string): { func(prototype: string): unknown };
  proto(convention: string, result: string, parameters: string[]): unknown;
  call(pointer: Pointer, proto: unknown, ...args: unknown[]): unknown;
  decode(pointer: Pointer, offset: number, type: string): unknown;
}

// Con el nombre en una variable, quien empaqueta el servidor no intenta meter
// la librería nativa dentro: se resuelve al arrancar el sentido.
const KOFFI = 'koffi';

/** Lo que ocupa un puntero. Node solo existe para Windows de 64 bits. */
const POINTER_BYTES = 8;

// Las tres primeras posiciones de toda tabla son las de IUnknown.
const QUERY_INTERFACE = 0;
const RELEASE = 2;
/** IMMDeviceEnumerator::EnumAudioEndpoints. */
const ENUM_ENDPOINTS = 3;
/** GetCount y el elemento número tal, en las dos listas (dispositivos y sesiones). */
const LIST_COUNT = 3;
const LIST_ITEM = 4;
/** IMMDevice::Activate. */
const DEVICE_ACTIVATE = 3;
/** IAudioSessionManager2::GetSessionEnumerator. */
const SESSION_LIST = 5;
/** IAudioSessionControl::GetState. */
const SESSION_STATE = 3;
/** IAudioSessionControl2::GetProcessId. */
const SESSION_PROCESS_ID = 14;
/** IAudioMeterInformation::GetPeakValue. */
const METER_PEAK = 3;

const FLOWS: Readonly<Record<AudioFlow, number>> = { output: 0, input: 1 };
/** Solo los dispositivos enchufados y activados. */
const DEVICE_STATE_ACTIVE = 1;
/** El flujo de la sesión está en marcha. */
const SESSION_ACTIVE = 1;
const CLSCTX_INPROC_SERVER = 1;
const CLSCTX_ALL = 23;
const COINIT_MULTITHREADED = 0;
/** COM ya estaba abierto en este hilo de otro modo: sirve igual. */
const RPC_E_CHANGED_MODE = 0x80010106;

/** Un identificador de COM, en el orden de bytes en que lo espera el sistema. */
export function guidBytes(text: string): Buffer {
  const hex = Buffer.from(text.split('-').join(''), 'hex');
  if (hex.length !== 16) throw new Error('el identificador no tiene 16 bytes');
  const bytes = Buffer.alloc(16);
  bytes.writeUInt32LE(hex.readUInt32BE(0), 0);
  bytes.writeUInt16LE(hex.readUInt16BE(4), 4);
  bytes.writeUInt16LE(hex.readUInt16BE(6), 6);
  hex.copy(bytes, 8, 8);
  return bytes;
}

const CLSID_DEVICE_ENUMERATOR = guidBytes('BCDE0395-E52F-467C-8E3D-C4579291692E');
const IID_DEVICE_ENUMERATOR = guidBytes('A95664D2-9614-4F35-A746-DE8DB63617E6');
const IID_SESSION_MANAGER = guidBytes('77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F');
const IID_SESSION_CONTROL = guidBytes('BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D');
const IID_METER = guidBytes('C02216F6-8C67-4B5B-9D00-D008E73E0064');

let loaded: Promise<WindowsAudioApi> | undefined;

async function bind(): Promise<WindowsAudioApi> {
  const [{ default: koffi }, windows] = await Promise.all([
    import(KOFFI) as Promise<{ default: Koffi }>,
    loadWindowsApi(),
  ]);
  const ole32 = koffi.load('ole32.dll');
  const coInitializeEx = ole32.func(
    'int32 __stdcall CoInitializeEx(void *reserved, uint32 model)',
  ) as (reserved: null, model: number) => number;
  const coCreateInstance = ole32.func(
    'int32 __stdcall CoCreateInstance(const uint8 *clsid, void *outer, uint32 context, const uint8 *iid, _Out_ void **object)',
  ) as (
    clsid: Buffer,
    outer: null,
    context: number,
    iid: Buffer,
    object: (Pointer | null)[],
  ) => number;

  // Sin nombre: declarar dos veces un tipo con nombre es un error de koffi.
  const proto = (...parameters: string[]) =>
    koffi.proto('__stdcall', 'int32', ['void *', ...parameters]);
  const protos = {
    release: koffi.proto('__stdcall', 'uint32', ['void *']),
    queryInterface: proto('const uint8 *', '_Out_ void **'),
    endpoints: proto('int', 'uint32', '_Out_ void **'),
    count: proto('_Out_ int32 *'),
    item: proto('int32', '_Out_ void **'),
    activate: proto('const uint8 *', 'uint32', 'void *', '_Out_ void **'),
    object: proto('_Out_ void **'),
    number: proto('_Out_ uint32 *'),
    level: proto('_Out_ float *'),
  };

  /** Llama a la función que está en esa posición de la tabla del objeto. */
  function call(object: Pointer, index: number, type: unknown, ...args: unknown[]): number {
    const table = koffi.decode(object, 0, 'void *') as Pointer;
    const method = koffi.decode(table, index * POINTER_BYTES, 'void *') as Pointer;
    return koffi.call(method, type, object, ...args) as number;
  }

  /** El objeto que da una llamada. Lanza si la llamada falla o no da ninguno. */
  function take(ask: (object: (Pointer | null)[]) => number): Pointer {
    const box: (Pointer | null)[] = [null];
    const result = ask(box);
    const object = box[0];
    if (result < 0 || typeof object !== 'bigint' || object === 0n) {
      throw new Error('una llamada de audio del sistema falló');
    }
    return object;
  }

  /** El número que da una llamada. Lanza si la llamada falla. */
  function ask(object: Pointer, index: number, type: unknown): number {
    const box = [0];
    if (call(object, index, type, box) < 0)
      throw new Error('una llamada de audio del sistema falló');
    return box[0] ?? 0;
  }

  let comOpen = false;

  function activeSessions(flow: AudioFlow): AudioSession[] {
    if (!comOpen) {
      const result = coInitializeEx(null, COINIT_MULTITHREADED);
      if (result < 0 && result >>> 0 !== RPC_E_CHANGED_MODE) {
        throw new Error('el sistema no dejó abrir COM');
      }
      comOpen = true;
    }

    // Todo lo que se abre se apunta aquí y se suelta al final, pase lo que pase.
    const held: Pointer[] = [];
    const hold = (object: Pointer): Pointer => {
      held.push(object);
      return object;
    };
    try {
      const enumerator = hold(
        take((box) =>
          coCreateInstance(
            CLSID_DEVICE_ENUMERATOR,
            null,
            CLSCTX_INPROC_SERVER,
            IID_DEVICE_ENUMERATOR,
            box,
          ),
        ),
      );
      const devices = hold(
        take((box) =>
          call(enumerator, ENUM_ENDPOINTS, protos.endpoints, FLOWS[flow], DEVICE_STATE_ACTIVE, box),
        ),
      );
      const deviceCount = ask(devices, LIST_COUNT, protos.count);
      const sessions: AudioSession[] = [];
      let failed = 0;
      // Los flujos que no estaban parados, y cuántos de ellos no se dejaron mirar.
      let tried = 0;
      let lost = 0;
      for (let d = 0; d < deviceCount; d += 1) {
        try {
          const device = hold(take((box) => call(devices, LIST_ITEM, protos.item, d, box)));
          const manager = hold(
            take((box) =>
              call(
                device,
                DEVICE_ACTIVATE,
                protos.activate,
                IID_SESSION_MANAGER,
                CLSCTX_ALL,
                null,
                box,
              ),
            ),
          );
          const list = hold(take((box) => call(manager, SESSION_LIST, protos.object, box)));
          const sessionCount = ask(list, LIST_COUNT, protos.count);
          for (let s = 0; s < sessionCount; s += 1) {
            tried += 1;
            try {
              const control = hold(take((box) => call(list, LIST_ITEM, protos.item, s, box)));
              if (ask(control, SESSION_STATE, protos.count) !== SESSION_ACTIVE) {
                tried -= 1;
                continue;
              }
              const identity = hold(
                take((box) =>
                  call(control, QUERY_INTERFACE, protos.queryInterface, IID_SESSION_CONTROL, box),
                ),
              );
              const executable = windows.executableOf(
                ask(identity, SESSION_PROCESS_ID, protos.number),
              );
              if (flow === 'input') {
                // De un micrófono solo se mira quién lo tiene abierto.
                sessions.push({ executable });
                continue;
              }
              const meter = hold(
                take((box) =>
                  call(control, QUERY_INTERFACE, protos.queryInterface, IID_METER, box),
                ),
              );
              sessions.push({ executable, level: ask(meter, METER_PEAK, protos.level) });
            } catch {
              // Una sesión que se cierra mientras se mira: como si no estuviera.
              lost += 1;
            }
          }
        } catch {
          // Un dispositivo que se desenchufa mientras se mira.
          failed += 1;
        }
      }
      // Si no se pudo mirar ninguno, no es que no suene nada: es que no se sabe.
      if (deviceCount > 0 && failed === deviceCount) {
        throw new Error('ningún dispositivo de audio se dejó mirar');
      }
      // Lo mismo con los flujos: si había alguno en marcha y fallaron todos, una
      // lista vacía diría «no suena nada» cuando lo cierto es que no se sabe.
      if (tried > 0 && lost === tried) {
        throw new Error('ningún flujo de audio en marcha se dejó mirar');
      }
      return sessions;
    } finally {
      for (const object of held.reverse()) {
        try {
          call(object, RELEASE, protos.release);
        } catch {
          // Soltar uno no puede impedir soltar los demás.
        }
      }
    }
  }

  return { activeSessions };
}

/** Enlaza las llamadas una vez por proceso. Si falla, la siguiente vez lo vuelve a intentar. */
export function loadWindowsAudioApi(): Promise<WindowsAudioApi> {
  loaded ??= bind().catch((err: unknown) => {
    loaded = undefined;
    throw err;
  });
  return loaded;
}

export interface WindowsAudioReaderOptions {
  /** Para los tests. Sin ella, `process.platform`. */
  platform?: NodeJS.Platform;
  /** Para los tests. Sin ella, las llamadas de verdad. */
  load?: () => Promise<WindowsAudioApi>;
}

/**
 * El lector de verdad de los sentidos que miran el audio. Los mensajes de sus
 * errores no llevan ningún ejecutable.
 */
export function createWindowsAudioReader({
  platform = process.platform,
  load = loadWindowsAudioApi,
}: WindowsAudioReaderOptions = {}): AudioReader {
  let api: WindowsAudioApi | undefined;
  // Cambia con cada arranque y cada parada: un arranque que acaba tarde lo nota.
  let generation = 0;

  return {
    async start(signal) {
      signal.throwIfAborted();
      if (platform !== 'win32') throw new Error('el audio del equipo solo se sabe leer en Windows');
      generation += 1;
      const mine = generation;
      let bound: WindowsAudioApi;
      try {
        bound = await load();
      } catch (err) {
        // El error de la librería puede traer rutas de dónde está instalado el
        // servidor: va como causa, que solo se ve en el registro de depuración.
        throw new Error('no se pudieron enlazar las llamadas de audio del sistema', { cause: err });
      }
      signal.throwIfAborted();
      if (mine !== generation) throw new Error('el lector de audio se paró mientras arrancaba');
      api = bound;
    },
    read(flow, signal): Promise<readonly AudioSession[]> {
      try {
        signal.throwIfAborted();
        if (api === undefined) throw new Error('el lector de audio no está arrancado');
        // La dirección la escribe el código de cada sentido; otra cosa no llega al sistema.
        if (!Object.hasOwn(FLOWS, flow)) throw new Error('dirección de audio desconocida');
        return Promise.resolve(api.activeSessions(flow));
      } catch (err) {
        return Promise.reject(err instanceof Error ? err : new Error('falló el lector de audio'));
      }
    },
    stop() {
      // No hay nada que soltar: cada lectura suelta lo que abre.
      generation += 1;
      api = undefined;
      return Promise.resolve();
    },
  };
}
