/**
 * Quien lee de OBS (D-1, ADR 0039 §2): habla con el servidor de control que
 * OBS trae de serie (obs-websocket, protocolo 5), solo en `127.0.0.1`.
 *
 * Solo pregunta tres cosas: si emite, qué escena se ve y, si se le dice qué
 * fuente de audio mirar, si está silenciada. No se suscribe a ningún aviso de
 * OBS y no le manda ninguna orden.
 *
 * La conexión se queda abierta entre lecturas; si se cae, la lectura
 * siguiente la abre otra vez. Que nadie escuche en el puerto no es un error:
 * OBS está cerrado o tiene apagado su servidor de control.
 *
 * La contraseña no sale de aquí: a OBS le llega una prueba de que se conoce.
 * Ningún error lleva la contraseña ni el nombre de una escena o de una fuente.
 */
import { createHash } from 'node:crypto';
import { WebSocket, type RawData } from 'ws';
import type { ObsReader, ObsReading } from '@proyecto-shiro/core/node';
import { rawDataToText } from './ws-text.js';

export interface ObsReaderOptions {
  /** El puerto del servidor de control de OBS, en este equipo. */
  port: number;
  /** Su contraseña. Sin ella solo se puede leer de un OBS que no la pida. */
  password?: string;
  /** El nombre en OBS de la fuente de audio que mirar. Sin él no se mira ninguna. */
  audioSource?: string;
  /** Para los tests: lo que se espera a OBS, como mucho, hasta estar identificado. */
  connectTimeoutMs?: number;
}

/** El lector, y si ahora mismo tiene una conexión abierta con OBS. */
export interface ObsConnection extends ObsReader {
  readonly connected: boolean;
}

const HOST = '127.0.0.1';
/** La versión del protocolo que se habla. */
const RPC_VERSION = 1;
const OP_HELLO = 0;
const OP_IDENTIFY = 1;
const OP_IDENTIFIED = 2;
const OP_REQUEST = 6;
const OP_RESPONSE = 7;
/** El código con que OBS cierra si la contraseña no vale. */
const CLOSE_AUTH_FAILED = 4009;
const CONNECT_TIMEOUT_MS = 5_000;
/** Lo que se le pregunta a OBS cabe de sobra; más que esto no es una respuesta. */
const MAX_MESSAGE_BYTES = 256 * 1024;

interface Pending {
  resolve: (data: Record<string, unknown>) => void;
  reject: (error: Error) => void;
}

/** Una conexión ya identificada, con las preguntas que esperan respuesta. */
interface Session {
  socket: WebSocket;
  pending: Map<string, Pending>;
}

/** La conexión se perdió. Con una que ya estaba abierta se prueba otra vez con una nueva. */
class ConnectionLost extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Un mensaje de OBS: su código y sus datos. `undefined` si no se entiende. */
function parseMessage(
  data: RawData,
  isBinary: boolean,
): { op: number; d: Record<string, unknown> } | undefined {
  if (isBinary) return undefined;
  try {
    const message: unknown = JSON.parse(rawDataToText(data));
    if (!isRecord(message) || typeof message.op !== 'number' || !isRecord(message.d)) {
      return undefined;
    }
    return { op: message.op, d: message.d };
  } catch {
    return undefined;
  }
}

function sha256Base64(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('base64');
}

/** La prueba de que se conoce la contraseña, como la pide OBS. */
export function obsAuthentication(password: string, salt: string, challenge: string): string {
  return sha256Base64(sha256Base64(password + salt) + challenge);
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new Error('se abortó la lectura de OBS');
}

export function createObsReader(options: ObsReaderOptions): ObsConnection {
  const { port, password, audioSource } = options;
  const connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  let session: Session | undefined;
  let counter = 0;
  /** Cuántas veces se ha parado: una conexión que se abría mientras tanto ya no se quiere. */
  let stops = 0;

  /** Cierra una conexión y da por fallidas las preguntas que esperaban. */
  function drop(target: Session, error: Error): void {
    if (session === target) session = undefined;
    for (const waiting of target.pending.values()) waiting.reject(error);
    target.pending.clear();
    target.socket.terminate();
  }

  /** Abre una conexión y se identifica. `undefined` si nadie escucha en el puerto. */
  function connect(signal: AbortSignal): Promise<Session | undefined> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://${HOST}:${String(port)}`, {
        handshakeTimeout: connectTimeoutMs,
        maxPayload: MAX_MESSAGE_BYTES,
        perMessageDeflate: false,
        followRedirects: false,
      });
      const opened: Session = { socket, pending: new Map() };
      const startedAfter = stops;
      let greeted = false;
      let identified = false;
      let settled = false;

      /** La promesa se resuelve una vez: lo que llegue después ya no cuenta. */
      const settle = (finish: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        finish();
      };
      const fail = (reason: string): void => {
        settle(() => {
          socket.terminate();
          reject(new Error(reason));
        });
      };
      const onAbort = (): void => {
        settle(() => {
          socket.terminate();
          reject(abortError(signal));
        });
      };
      signal.addEventListener('abort', onAbort, { once: true });
      // El tope cubre todo hasta estar identificado, no solo abrir la conexión:
      // algo que acepte la conexión y no diga nada no deja la lectura colgada.
      const timer = setTimeout(() => {
        fail('OBS no contestó al identificarse');
      }, connectTimeoutMs);

      socket.on('error', (error: Error & { code?: string }) => {
        if (identified) {
          drop(opened, new ConnectionLost('se cayó la conexión con OBS'));
        } else if (error.code === 'ECONNREFUSED') {
          settle(() => {
            socket.terminate();
            resolve(undefined);
          });
        } else {
          fail('no se pudo conectar con OBS');
        }
      });
      socket.on('close', (code) => {
        if (identified) drop(opened, new ConnectionLost('OBS cerró la conexión'));
        else if (code === CLOSE_AUTH_FAILED) fail('OBS rechazó la contraseña');
        else fail('OBS cerró la conexión antes de identificarse');
      });
      socket.on('message', (data, isBinary) => {
        const message = parseMessage(data, isBinary);
        if (message === undefined) {
          if (identified) drop(opened, new Error('OBS mandó algo que no se entiende'));
          else fail('OBS mandó algo que no se entiende');
          return;
        }
        const { op, d } = message;
        if (!identified && op === OP_HELLO) {
          // Solo cuenta el primer saludo: no se identifica dos veces.
          if (greeted) return;
          greeted = true;
          let authentication: string | undefined;
          if (d.authentication !== undefined) {
            const { challenge, salt } = isRecord(d.authentication) ? d.authentication : {};
            if (typeof challenge !== 'string' || typeof salt !== 'string') {
              fail('OBS mandó algo que no se entiende');
              return;
            }
            if (password === undefined || password === '') {
              fail('OBS pide una contraseña y no se le ha dado ninguna');
              return;
            }
            authentication = obsAuthentication(password, salt, challenge);
          }
          // `eventSubscriptions: 0`: no se pide ningún aviso, solo se pregunta.
          const identify = {
            rpcVersion: RPC_VERSION,
            eventSubscriptions: 0,
            ...(authentication !== undefined ? { authentication } : {}),
          };
          socket.send(JSON.stringify({ op: OP_IDENTIFY, d: identify }), (error) => {
            if (error != null) fail('no se pudo conectar con OBS');
          });
        } else if (!identified && op === OP_IDENTIFIED) {
          if (stops !== startedAfter) {
            fail('se paró el lector de OBS');
            return;
          }
          settle(() => {
            identified = true;
            session = opened;
            resolve(opened);
          });
        } else if (identified && op === OP_RESPONSE) {
          const id = typeof d.requestId === 'string' ? d.requestId : '';
          const waiting = opened.pending.get(id);
          if (waiting === undefined) return;
          opened.pending.delete(id);
          const status = isRecord(d.requestStatus) ? d.requestStatus : {};
          if (status.result === true && isRecord(d.responseData)) {
            waiting.resolve(d.responseData);
          } else {
            const code = typeof status.code === 'number' ? status.code : 0;
            waiting.reject(new Error(`OBS no contestó a la pregunta (código ${String(code)})`));
          }
        }
        // Lo demás (un aviso que no se pidió) se ignora.
      });
    });
  }

  /**
   * Una pregunta a OBS. Si se aborta mientras espera la respuesta, la conexión
   * se suelta: esa respuesta ya no interesa.
   */
  function request(
    target: Session,
    requestType: string,
    requestData: Record<string, unknown> | undefined,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError(signal));
        return;
      }
      counter += 1;
      const requestId = String(counter);
      const onAbort = (): void => {
        drop(target, abortError(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      target.pending.set(requestId, {
        resolve: (data) => {
          signal.removeEventListener('abort', onAbort);
          resolve(data);
        },
        reject: (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(signal.aborted ? abortError(signal) : error);
        },
      });
      const d = { requestType, requestId, ...(requestData !== undefined ? { requestData } : {}) };
      target.socket.send(JSON.stringify({ op: OP_REQUEST, d }), (error) => {
        if (error != null) drop(target, new ConnectionLost('no se pudo preguntar a OBS'));
      });
    });
  }

  async function read(signal: AbortSignal): Promise<ObsReading> {
    signal.throwIfAborted();
    const kept = session;
    if (kept !== undefined) {
      try {
        return await ask(kept, signal);
      } catch (error) {
        // La conexión guardada pudo cerrarse sin que se supiera todavía, al
        // cerrar OBS por ejemplo: se prueba una vez con una nueva.
        if (signal.aborted || !(error instanceof ConnectionLost)) throw error;
      }
    }
    const fresh = await connect(signal);
    return fresh === undefined ? { open: false } : ask(fresh, signal);
  }

  /** Las preguntas de una lectura, por una conexión ya identificada. */
  async function ask(current: Session, signal: AbortSignal): Promise<ObsReading> {
    const [stream, scene, mute] = await Promise.all([
      request(current, 'GetStreamStatus', undefined, signal),
      request(current, 'GetCurrentProgramScene', undefined, signal),
      audioSource === undefined
        ? undefined
        : request(current, 'GetInputMute', { inputName: audioSource }, signal),
    ]);
    // Un OBS antiguo solo da el nombre de la escena con el campo viejo.
    const sceneName = scene.sceneName ?? scene.currentProgramSceneName;
    if (typeof stream.outputActive !== 'boolean' || typeof sceneName !== 'string') {
      throw new Error('OBS contestó algo que no se entiende');
    }
    if (mute === undefined) return { open: true, streaming: stream.outputActive, scene: sceneName };
    if (typeof mute.inputMuted !== 'boolean') {
      throw new Error('OBS contestó algo que no se entiende');
    }
    return {
      open: true,
      streaming: stream.outputActive,
      scene: sceneName,
      sourceMuted: mute.inputMuted,
    };
  }

  return {
    get connected() {
      return session !== undefined;
    },
    // Arrancar ya prueba la conexión: una contraseña que no vale se ve aquí.
    async start(signal) {
      signal.throwIfAborted();
      if (session === undefined) await connect(signal);
    },
    read,
    stop() {
      stops += 1;
      if (session !== undefined) drop(session, new Error('se paró el lector de OBS'));
      return Promise.resolve();
    },
  };
}
