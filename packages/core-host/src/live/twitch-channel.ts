/** Mantiene la sesión de EventSub y cuenta mensajes del chat en una ventana de un minuto. */
import type { ChannelState, ChannelStatus, IPublicChannel, Logger } from '@proyecto-shiro/core';
import WebSocket, { type RawData } from 'ws';
import type { TwitchAuth, TwitchIdentity } from './twitch-auth.js';
import { readJsonObject, TwitchAuthError, validateToken } from './twitch-oauth.js';

export const TWITCH_EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws';
export const TWITCH_API_URL = 'https://api.twitch.tv/helix';

export interface TwitchChannelOptions {
  /** Nombre de usuario del dueño, en minúsculas. */
  channel: string;
  auth: TwitchAuth;
  fetch: typeof fetch;
  logger: Logger;
  /** Avisa de los cambios de estado. */
  onChange?: () => void;
  /** El reloj del recuento, en milisegundos. Por defecto, uno que no retrocede. */
  now?: () => number;
  /** Dirección alternativa para las pruebas. */
  url?: string;
  delays?: Partial<TwitchChannelDelays>;
}

export interface TwitchChannelDelays {
  retryMinMs: number;
  retryMaxMs: number;
  needsLoginMs: number;
  validateEveryMs: number;
  welcomeMs: number;
  keepaliveGraceMs: number;
  /** Lo que se espera, como mucho, a una llamada a Twitch. */
  requestMs: number;
  /** Lo que tiene que aguantar una conexión para que su caída no cuente como seguida. */
  settleMs: number;
}

const DEFAULT_DELAYS: TwitchChannelDelays = {
  retryMinMs: 1_000,
  retryMaxMs: 300_000,
  needsLoginMs: 60_000,
  validateEveryMs: 3_600_000,
  welcomeMs: 10_000,
  keepaliveGraceMs: 5_000,
  requestMs: 15_000,
  settleMs: 60_000,
};
const CHAT_TYPE = 'channel.chat.message';
const CHAT_SCOPE = 'user:read:chat';
const MINUTE_MS = 60_000;
const MAX_MESSAGES = 6_000;
/** Un identificador de Twitch mide unas decenas de caracteres; más no se guarda. */
const MAX_ID_LENGTH = 128;
/** Twitch anuncia un plazo de silencio de 10 a 600 segundos; más no se le cree. */
const MAX_KEEPALIVE_SECONDS = 600;

/**
 * La dirección a la que Twitch pide mudar la conexión, si es suya: `wss`, de
 * `twitch.tv`, en el puerto de siempre y sin credenciales. Llega por la
 * conexión, así que no se le cree sin mirarla.
 */
export function twitchReconnectUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') return undefined;
  const address = URL.parse(value);
  if (address?.username !== '' || address.password !== '') return undefined;
  const ours =
    address.protocol === 'wss:' && address.port === '' && address.hostname.endsWith('.twitch.tv');
  return ours ? address : undefined;
}

type Timer = ReturnType<typeof setTimeout>;

interface Run {
  first: Promise<void>;
  finishFirst?: () => void;
  retryMs: number;
  /** La espera tras una conexión que cae: crece mientras caigan sin aguantar. */
  dropMs: number;
  retry?: Timer;
  connection?: Connection;
}

interface Connection {
  controller: AbortController;
  ready: boolean;
  token?: string;
  primary?: Session;
  replacement?: Session;
  validation?: Timer;
  settled?: Timer;
}

interface Session {
  socket: WebSocket;
  timer?: Timer;
  silenceMs?: number;
  disposed: boolean;
}

interface Permission {
  identity: TwitchIdentity;
  token: string;
}

class HelixError extends Error {
  constructor(readonly status: number) {
    super('Falló una llamada a la API de Twitch.');
  }
}

class MissingBroadcaster extends Error {}

function object(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function readFrame(raw: RawData): Record<string, unknown> | undefined {
  try {
    const bytes = Buffer.isBuffer(raw)
      ? raw
      : Array.isArray(raw)
        ? Buffer.concat(raw)
        : Buffer.from(raw);
    const parsed: unknown = JSON.parse(bytes.toString('utf8'));
    return object(parsed);
  } catch {
    return undefined;
  }
}

function needsLogin(): TwitchAuthError {
  return new TwitchAuthError('needs-login', 'Hay que repetir el alta de Twitch.');
}

function isLoginError(error: unknown): boolean {
  return error instanceof TwitchAuthError && error.kind === 'needs-login';
}

function closeSession(session: Session | undefined): void {
  if (session === undefined) return;
  session.disposed = true;
  clearTimeout(session.timer);
  session.socket.terminate();
}

function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}

export function createTwitchChannel(options: TwitchChannelOptions): IPublicChannel {
  const { auth, fetch, logger, onChange } = options;
  const now = options.now ?? (() => performance.now());
  const url = options.url ?? TWITCH_EVENTSUB_URL;
  const testUrl = options.url === undefined ? null : URL.parse(options.url);
  const delays = { ...DEFAULT_DELAYS, ...options.delays };
  const messages = new Map<string, number>();
  let nextExpiration = Infinity;
  let state: ChannelState = 'idle';
  let run: Run | undefined;
  let broadcasterId: string | undefined;
  let rejectedToken: string | undefined;

  /** La señal de una llamada a Twitch: la de la conexión, con un tope de tiempo. */
  const limited = (signal: AbortSignal): AbortSignal =>
    AbortSignal.any([signal, AbortSignal.timeout(delays.requestMs)]);

  function publish(next: ChannelState): void {
    if (state === next) return;
    state = next;
    try {
      onChange?.();
    } catch {
      logger.warn('Falló el aviso de cambio del canal de Twitch.');
    }
  }

  function prune(time: number): void {
    if (time < nextExpiration) return;
    nextExpiration = Infinity;
    for (const [id, receivedAt] of messages) {
      const expires = receivedAt + MINUTE_MS;
      if (expires <= time) messages.delete(id);
      else nextExpiration = Math.min(nextExpiration, expires);
    }
  }

  function count(id: string): void {
    const time = now();
    prune(time);
    if (messages.has(id) || messages.size >= MAX_MESSAGES) return;
    messages.set(id, time);
    nextExpiration = Math.min(nextExpiration, time + MINUTE_MS);
  }

  function current(owner: Run, connection: Connection): boolean {
    return run === owner && owner.connection === connection;
  }

  function disconnect(owner: Run): void {
    const connection = owner.connection;
    if (connection === undefined) return;
    delete owner.connection;
    clearTimeout(connection.validation);
    clearTimeout(connection.settled);
    closeSession(connection.primary);
    closeSession(connection.replacement);
    connection.controller.abort();
  }

  function retry(owner: Run, next: ChannelState, delay: number): void {
    if (run !== owner) return;
    disconnect(owner);
    if (run !== owner) return;
    owner.retry = setTimeout(() => {
      delete owner.retry;
      if (run === owner) void connect(owner);
    }, delay).unref();
    publish(next);
    owner.finishFirst?.();
  }

  function fail(owner: Run, error: unknown): void {
    if (isLoginError(error)) {
      retry(owner, 'needs-login', delays.needsLoginMs);
      return;
    }

    const delay = owner.retryMs;
    owner.retryMs = Math.min(delay * 2, delays.retryMaxMs);
    if (error instanceof MissingBroadcaster) {
      logger.warn('No existe el canal del dueño en Twitch.');
      retry(owner, 'failing', delays.retryMaxMs);
    } else {
      if (error instanceof HelixError) {
        logger.warn('Falló una llamada a la API de Twitch.', { status: error.status });
      } else {
        logger.warn('No se pudo conectar el canal de Twitch.');
      }
      retry(owner, 'failing', delay);
    }
  }

  function socketLost(owner: Run, connection: Connection): void {
    if (!connection.ready) {
      fail(owner, undefined);
      return;
    }
    // Si Twitch acepta la suscripción y corta cada vez, no se le llama cada segundo.
    const delay = owner.dropMs;
    owner.dropMs = Math.min(delay * 2, delays.retryMaxMs);
    owner.retryMs = Math.min(delays.retryMinMs * 2, delays.retryMaxMs);
    retry(owner, 'connecting', delay);
  }

  async function checkPermission(permission: Permission, signal: AbortSignal): Promise<void> {
    const validate = () => validateToken({ fetch, accessToken: permission.token, signal });
    let validated = await validate();
    if (validated === undefined) {
      signal.throwIfAborted();
      permission.token = await auth.renew(signal);
      validated = await validate();
    }
    signal.throwIfAborted();
    if (
      validated?.clientId !== permission.identity.clientId ||
      !validated.scopes.includes(CHAT_SCOPE)
    ) {
      rejectedToken = permission.token;
      throw needsLogin();
    }
  }

  async function helix(
    path: string,
    permission: Permission,
    signal: AbortSignal,
    body?: object,
  ): Promise<Response> {
    const send = () => {
      signal.throwIfAborted();
      return fetch(`${TWITCH_API_URL}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${permission.token}`,
          'Client-Id': permission.identity.clientId,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: limited(signal),
      });
    };
    let response = await send();
    if (response.status === 401) {
      discardBody(response);
      signal.throwIfAborted();
      permission.token = await auth.renew(signal);
      response = await send();
    }
    if (signal.aborted) {
      discardBody(response);
      signal.throwIfAborted();
    }
    return response;
  }

  async function resolveBroadcaster(permission: Permission, signal: AbortSignal): Promise<string> {
    const response = await helix(
      `/users?login=${encodeURIComponent(options.channel)}`,
      permission,
      signal,
    );
    if (!response.ok) {
      discardBody(response);
      throw new HelixError(response.status);
    }
    const { data } = await readJsonObject(response, signal);
    if (Array.isArray(data) && data.length === 0) throw new MissingBroadcaster();
    const id = Array.isArray(data) ? object(data[0])?.id : undefined;
    if (typeof id !== 'string' || id === '') throw new HelixError(response.status);
    return id;
  }

  async function validateConnected(
    owner: Run,
    connection: Connection,
    identity: TwitchIdentity,
  ): Promise<void> {
    const { signal } = connection.controller;
    try {
      const permission = { identity, token: await auth.accessToken(signal) };
      await checkPermission(permission, signal);
      connection.token = permission.token;
    } catch (error) {
      if (current(owner, connection) && isLoginError(error)) {
        fail(owner, error);
        return;
      }
    }
    if (current(owner, connection)) scheduleValidation(owner, connection, identity);
  }

  function scheduleValidation(owner: Run, connection: Connection, identity: TwitchIdentity): void {
    connection.validation = setTimeout(() => {
      void validateConnected(owner, connection, identity);
    }, delays.validateEveryMs).unref();
  }

  async function subscribe(
    owner: Run,
    connection: Connection,
    permission: Permission,
    channelId: string,
    sessionId: string,
  ): Promise<void> {
    try {
      const response = await helix(
        '/eventsub/subscriptions',
        permission,
        connection.controller.signal,
        {
          type: CHAT_TYPE,
          version: '1',
          condition: { broadcaster_user_id: channelId, user_id: permission.identity.userId },
          transport: { method: 'websocket', session_id: sessionId },
        },
      );
      discardBody(response);
      if (response.status !== 202) throw new HelixError(response.status);
      if (!current(owner, connection)) return;
      connection.ready = true;
      connection.token = permission.token;
      owner.retryMs = delays.retryMinMs;
      connection.settled = setTimeout(() => {
        owner.dropMs = delays.retryMinMs;
      }, delays.settleMs).unref();
      scheduleValidation(owner, connection, permission.identity);
      publish('connected');
      owner.finishFirst?.();
    } catch (error) {
      if (current(owner, connection)) fail(owner, error);
    }
  }

  function reconnectUrl(value: unknown): URL | undefined {
    const address = twitchReconnectUrl(value);
    if (address !== undefined || testUrl === null || typeof value !== 'string') return address;
    // Solo con la opción `url`, que es de pruebas: el mismo servidor de mentira.
    const test = URL.parse(value);
    if (test?.username !== '' || test.password !== '') return undefined;
    const same =
      (test.protocol === 'ws:' || test.protocol === 'wss:') && test.host === testUrl.host;
    return same ? test : undefined;
  }

  function openSession(
    owner: Run,
    connection: Connection,
    address: string | URL,
    onWelcome: (session: Session, id: string) => void,
  ): Session {
    const socket = new WebSocket(address, {
      handshakeTimeout: delays.welcomeMs,
      maxPayload: 256 * 1024,
      perMessageDeflate: false,
      followRedirects: false,
    });
    const session: Session = { socket, disposed: false };
    let welcomeHandler: typeof onWelcome | undefined = onWelcome;

    const active = () => !session.disposed && current(owner, connection);
    const resetDeadline = (ms: number) => {
      clearTimeout(session.timer);
      session.timer = setTimeout(() => {
        if (active()) socketLost(owner, connection);
      }, ms).unref();
    };
    const invalid = () => {
      logger.warn('Llegó una trama inválida de EventSub.');
      socketLost(owner, connection);
    };

    resetDeadline(delays.welcomeMs);
    socket.on('error', () => {
      if (active()) socketLost(owner, connection);
    });
    socket.on('close', () => {
      if (active()) socketLost(owner, connection);
    });
    socket.on('message', (raw) => {
      if (!active()) return;
      // Los campos de una notificación se toman únicamente de los metadatos.
      const frame = readFrame(raw);
      const metadata = object(frame?.metadata);
      const type = metadata?.message_type;
      if (typeof type !== 'string') {
        invalid();
        return;
      }
      if (session.silenceMs === undefined) {
        const welcome =
          type === 'session_welcome' ? object(object(frame?.payload)?.session) : undefined;
        const id = welcome?.id;
        const seconds = welcome?.keepalive_timeout_seconds;
        if (
          typeof id !== 'string' ||
          id === '' ||
          typeof seconds !== 'number' ||
          !Number.isFinite(seconds) ||
          seconds <= 0
        ) {
          invalid();
          return;
        }
        session.silenceMs =
          Math.min(seconds, MAX_KEEPALIVE_SECONDS) * 1000 + delays.keepaliveGraceMs;
        resetDeadline(session.silenceMs);
        const handler = welcomeHandler;
        welcomeHandler = undefined;
        handler?.(session, id);
        return;
      }

      resetDeadline(session.silenceMs);
      if (type === 'notification' && metadata?.subscription_type === CHAT_TYPE) {
        const id = metadata.message_id;
        if (typeof id === 'string' && id !== '' && id.length <= MAX_ID_LENGTH) count(id);
      } else if (type === 'revocation') {
        const status = object(object(frame?.payload)?.subscription)?.status;
        if (status === 'authorization_revoked' || status === 'user_removed') {
          rejectedToken = connection.token;
          fail(owner, needsLogin());
        } else {
          fail(owner, undefined);
        }
      } else if (type === 'session_reconnect' && connection.replacement === undefined) {
        const address = reconnectUrl(object(object(frame?.payload)?.session)?.reconnect_url);
        if (address === undefined || !connection.ready) {
          socketLost(owner, connection);
          return;
        }
        try {
          connection.replacement = openSession(owner, connection, address, (replacement) => {
            closeSession(connection.primary);
            connection.primary = replacement;
            delete connection.replacement;
          });
        } catch {
          socketLost(owner, connection);
        }
      }
    });
    return session;
  }

  async function connect(owner: Run): Promise<void> {
    const connection: Connection = { controller: new AbortController(), ready: false };
    owner.connection = connection;
    const { signal } = connection.controller;
    try {
      const identity = auth.identity();
      if (identity === undefined) throw needsLogin();
      if (state === 'idle') publish('connecting');
      signal.throwIfAborted();
      const permission = { identity, token: await auth.accessToken(signal) };
      signal.throwIfAborted();
      // Un permiso rechazado por el canal puede seguir vigente en el archivo del alta.
      if (permission.token === rejectedToken) throw needsLogin();
      rejectedToken = undefined;
      if (state === 'needs-login') publish('connecting');
      await checkPermission(permission, signal);
      const channelId = broadcasterId ?? (await resolveBroadcaster(permission, signal));
      if (!current(owner, connection)) return;
      broadcasterId = channelId;
      connection.token = permission.token;
      connection.primary = openSession(owner, connection, url, (_session, id) => {
        void subscribe(owner, connection, permission, channelId, id);
      });
    } catch (error) {
      if (current(owner, connection)) fail(owner, error);
    }
  }

  function shutdown(owner: Run): void {
    run = undefined;
    clearTimeout(owner.retry);
    disconnect(owner);
    messages.clear();
    nextExpiration = Infinity;
    rejectedToken = undefined;
    owner.finishFirst?.();
    publish('idle');
  }

  return {
    id: 'twitch',
    start(signal): Promise<void> {
      if (run !== undefined) return run.first;

      let resolveFirst!: () => void;
      let rejectFirst!: (reason: unknown) => void;
      const first = new Promise<void>((resolve, reject) => {
        resolveFirst = resolve;
        rejectFirst = reject;
      });
      if (signal.aborted) {
        rejectFirst(signal.reason);
        return first;
      }
      const abort = () => {
        rejectFirst(signal.reason);
        shutdown(owner);
      };
      const owner: Run = {
        first,
        retryMs: delays.retryMinMs,
        dropMs: delays.retryMinMs,
        finishFirst() {
          delete owner.finishFirst;
          signal.removeEventListener('abort', abort);
          resolveFirst();
        },
      };
      run = owner;
      signal.addEventListener('abort', abort, { once: true });
      void connect(owner);
      return first;
    },
    status(): ChannelStatus {
      // Lo caducado se olvida también sin conexión: no se guarda de más.
      prune(now());
      if (state !== 'connected') return { state, messagesPerMinute: 0 };
      return { state, messagesPerMinute: messages.size };
    },
    stop(): Promise<void> {
      if (run !== undefined) shutdown(run);
      return Promise.resolve();
    },
  };
}
