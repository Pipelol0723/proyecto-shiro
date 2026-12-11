import { setTimeout as wait } from 'node:timers/promises';
import { Logger, type IPublicChannel } from '@proyecto-shiro/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { TwitchAuth, TwitchIdentity } from '../../../src/live/twitch-auth.js';
import {
  createTwitchChannel,
  TWITCH_API_URL,
  twitchReconnectUrl,
  type TwitchChannelOptions,
} from '../../../src/live/twitch-channel.js';
import {
  refreshTokens,
  TwitchAuthError,
  TWITCH_TOKEN_URL,
  TWITCH_VALIDATE_URL,
} from '../../../src/live/twitch-oauth.js';
import { describeChannelContract } from '../../helpers/channel-contract.js';

const CHAT_TYPE = 'channel.chat.message';
const ACCESS = 'ACCESO-FICTICIO-DEL-CHAT';
const RENEWED = 'ACCESO-FICTICIO-RENOVADO';
const REFRESH = 'RENOVACION-FICTICIA';
const CHAT_TEXT = 'TEXTO-SECRETO-DEL-CHAT';
const CHAT_AUTHOR = 'autor_secreto';
const IDENTITY: TwitchIdentity = {
  clientId: 'app-de-prueba',
  userId: '42',
  login: 'shiro_prueba',
  scopes: ['user:read:chat'],
};
const USERS_URL = `${TWITCH_API_URL}/users?login=due%C3%B1o`;
const SUBSCRIPTIONS_URL = `${TWITCH_API_URL}/eventsub/subscriptions`;

async function until(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 2_000;
  while (!condition()) {
    if (performance.now() >= deadline) throw new Error('Se agotó la espera de la prueba.');
    await wait(5);
  }
}

function send(socket: WebSocket, type: string, payload?: object): void {
  socket.send(JSON.stringify({ metadata: { message_type: type }, payload }));
}

function notification(socket: WebSocket, id: string, type = CHAT_TYPE): void {
  socket.send(
    JSON.stringify({
      metadata: { message_type: 'notification', message_id: id, subscription_type: type },
      payload: { event: { message: { text: CHAT_TEXT }, chatter_user_login: CHAT_AUTHOR } },
    }),
  );
}

const servers = new Set<WebSocketServer>();
const channels: IPublicChannel[] = [];

function closeServer(server: WebSocketServer): Promise<void> {
  for (const socket of server.clients) socket.terminate();
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else {
        servers.delete(server);
        resolve();
      }
    });
  });
}

async function eventSub({ port = 0, welcome = true, keepaliveSeconds = 30 } = {}) {
  const server = new WebSocketServer({ host: '127.0.0.1', port });
  servers.add(server);
  const sockets: WebSocket[] = [];
  const received: unknown[] = [];
  server.on('connection', (socket) => {
    sockets.push(socket);
    socket.on('message', (frame) => received.push(frame));
    if (welcome) {
      send(socket, 'session_welcome', {
        session: {
          id: `sesion-${String(sockets.length)}`,
          keepalive_timeout_seconds: keepaliveSeconds,
        },
      });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (address === null || typeof address === 'string')
    throw new Error('Falta el puerto de EventSub.');
  return {
    server,
    sockets,
    received,
    port: address.port,
    url: `ws://127.0.0.1:${String(address.port)}/ws`,
    socket(index = 0): WebSocket {
      const socket = sockets[index];
      if (socket === undefined) throw new Error('Falta la conexión de EventSub.');
      return socket;
    },
  };
}

afterEach(async () => {
  await Promise.all(channels.splice(0).map((channel) => channel.stop()));
  await Promise.all([...servers].map(closeServer));
  vi.restoreAllMocks();
});

function fixture(options: Pick<TwitchChannelOptions, 'url' | 'now' | 'delays'>) {
  let identity: TwitchIdentity | undefined = IDENTITY;
  let token = ACCESS;
  let users = () => Response.json({ data: [{ id: '123' }] });
  let validation = () =>
    Response.json({
      client_id: IDENTITY.clientId,
      user_id: IDENTITY.userId,
      login: IDENTITY.login,
      scopes: IDENTITY.scopes,
      expires_in: 3600,
    });
  const statuses: number[] = [];
  const subscriptionTimes: number[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>((input) => {
    if (input === TWITCH_VALIDATE_URL) return Promise.resolve(validation());
    if (input === TWITCH_TOKEN_URL)
      return Promise.resolve(
        Response.json({
          access_token: RENEWED,
          refresh_token: 'renovación-ficticia-nueva',
          expires_in: 3600,
          scope: IDENTITY.scopes,
          token_type: 'bearer',
        }),
      );
    if (input === USERS_URL) return Promise.resolve(users());
    if (input === SUBSCRIPTIONS_URL) {
      subscriptionTimes.push(performance.now());
      return Promise.resolve(
        new Response(`${ACCESS} ${REFRESH} ${CHAT_TEXT}`, { status: statuses.shift() ?? 202 }),
      );
    }
    return Promise.reject(new Error('Dirección HTTP inesperada en la prueba.'));
  });
  const auth = {
    identity: vi.fn(() => identity),
    accessToken: vi.fn<TwitchAuth['accessToken']>(() => Promise.resolve(token)),
    renew: vi.fn<TwitchAuth['renew']>(async (signal) => {
      const granted = await refreshTokens({
        fetch,
        signal,
        clientId: IDENTITY.clientId,
        refreshToken: REFRESH,
      });
      token = granted.accessToken;
      return token;
    }),
  } satisfies TwitchAuth;
  const logger = new Logger('debug');
  const logs = [
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined),
    vi.spyOn(logger, 'info').mockImplementation(() => undefined),
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined),
    vi.spyOn(logger, 'error').mockImplementation(() => undefined),
  ];
  const onChange = vi.fn(() => callback());
  const states: string[] = [];
  let callback = () => {
    states.push(channel.status().state);
  };
  const channel = createTwitchChannel({
    channel: 'dueño',
    auth,
    fetch,
    logger,
    onChange,
    url: options.url,
    now: options.now,
    delays: {
      retryMinMs: 40,
      retryMaxMs: 160,
      needsLoginMs: 150,
      validateEveryMs: 10_000,
      welcomeMs: 350,
      keepaliveGraceMs: 10,
      ...options.delays,
    },
  });
  channels.push(channel);
  return {
    channel,
    auth,
    fetch,
    logs,
    onChange,
    states,
    statuses,
    subscriptionTimes,
    start: (signal = new AbortController().signal) => channel.start(signal),
    setIdentity: (next: TwitchIdentity | undefined) => {
      identity = next;
    },
    setUsers: (reply: () => Response) => {
      users = reply;
    },
    setValidation: (reply: () => Response) => {
      validation = reply;
    },
    setCallback: (next: () => void) => {
      callback = next;
    },
    requests: (url: string) =>
      fetch.mock.calls.filter(([input]) => input === url).map(([, init]) => init),
  };
}

describe('canal de Twitch', () => {
  it('espera sin abrir conexiones hasta que aparece un alta', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url, delays: { needsLoginMs: 20 } });
    f.setIdentity(undefined);
    await f.start();
    await until(() => f.auth.identity.mock.calls.length >= 2);
    expect(f.channel.status()).toEqual({ state: 'needs-login', messagesPerMinute: 0 });
    expect(f.states).toEqual(['needs-login']);
    expect(f.fetch).not.toHaveBeenCalled();
    expect(f.auth.accessToken).not.toHaveBeenCalled();
    expect(server.sockets).toHaveLength(0);

    f.setIdentity(IDENTITY);
    await until(() => f.channel.status().state === 'connected');
    expect(f.states).toEqual(['needs-login', 'connecting', 'connected']);
  });

  it('busca al dueño y se suscribe con las cabeceras y el cuerpo de EventSub', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    await f.start();
    expect(f.channel.id).toBe('twitch');
    expect(f.states).toEqual(['connecting', 'connected']);
    expect(f.channel.status()).toEqual({ state: 'connected', messagesPerMinute: 0 });
    expect(f.requests(TWITCH_VALIDATE_URL)).toEqual([
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: `OAuth ${ACCESS}` },
      }),
    ]);
    expect(f.requests(USERS_URL)).toEqual([
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: `Bearer ${ACCESS}`, 'Client-Id': IDENTITY.clientId },
        body: undefined,
      }),
    ]);
    expect(f.requests(SUBSCRIPTIONS_URL)).toEqual([
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ACCESS}`,
          'Client-Id': IDENTITY.clientId,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: CHAT_TYPE,
          version: '1',
          condition: { broadcaster_user_id: '123', user_id: '42' },
          transport: { method: 'websocket', session_id: 'sesion-1' },
        }),
      }),
    ]);
  });

  it('cuenta solo notificaciones de chat distintas y caduca los identificadores', async () => {
    const server = await eventSub();
    let time = 100_000;
    const f = fixture({ url: server.url, now: () => time });
    await f.start();
    notification(server.socket(), 'uno');
    await until(() => f.channel.status().messagesPerMinute === 1);
    time += 10_000;
    notification(server.socket(), 'uno');
    notification(server.socket(), 'otro-tipo', 'channel.follow');
    notification(server.socket(), 'dos');
    await until(() => f.channel.status().messagesPerMinute >= 2);
    expect(f.channel.status().messagesPerMinute).toBe(2);
    time += 50_001;
    expect(f.channel.status().messagesPerMinute).toBe(1);
    expect(f.states).toEqual(['connecting', 'connected']);
    expect(server.received).toEqual([]);
    await f.channel.stop();
    expect(f.channel.status()).toEqual({ state: 'idle', messagesPerMinute: 0 });
  });

  it('no cuenta un aviso con un identificador vacío o demasiado largo', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    await f.start();
    notification(server.socket(), '');
    notification(server.socket(), 'x'.repeat(129));
    notification(server.socket(), 'x'.repeat(128));
    // Llegan en orden: con el último contado, los demás ya se miraron.
    notification(server.socket(), 'último');
    await until(() => f.channel.status().messagesPerMinute >= 2);
    expect(f.channel.status().messagesPerMinute).toBe(2);
  });

  it('espacia también los reintentos si Twitch revoca nada más suscribirse', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    await f.start();
    for (let round = 1; round <= 3; round++) {
      await until(() => f.states.filter((state) => state === 'connected').length === round);
      send(server.socket(round - 1), 'revocation', {
        subscription: { status: 'version_removed' },
      });
    }
    await until(() => f.subscriptionTimes.length === 4);
    const [first = 0, second = 0, third = 0, fourth = 0] = f.subscriptionTimes;
    expect(second - first).toBeGreaterThanOrEqual(35);
    expect(third - second).toBeGreaterThanOrEqual(75);
    expect(fourth - third).toBeGreaterThanOrEqual(155);
  });

  it('conserva hasta seis mil identificadores y admite nuevos cuando caducan', async () => {
    const server = await eventSub();
    let time = 100_000;
    const f = fixture({ url: server.url, now: () => time });
    await f.start();
    notification(server.socket(), 'primero');
    await until(() => f.channel.status().messagesPerMinute === 1);
    time += 10_000;
    for (let id = 0; id < 6_000; id++) notification(server.socket(), String(id));
    // El traslado confirma que ya se leyó el lote completo de la conexión anterior.
    send(server.socket(), 'session_reconnect', { session: { reconnect_url: server.url } });
    await until(
      () => server.sockets.length === 2 && server.socket().readyState === WebSocket.CLOSED,
    );
    expect(f.channel.status().messagesPerMinute).toBe(6_000);
    time += 50_001;
    expect(f.channel.status().messagesPerMinute).toBe(5_999);
    notification(server.socket(1), '5999');
    await until(() => f.channel.status().messagesPerMinute === 6_000);
  });

  it('descarta el texto, el autor, los permisos y los cuerpos al registrar fallos', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    const errors: unknown[] = [];
    await f.start().catch((error: unknown) => {
      errors.push(error);
    });
    notification(server.socket(), 'uno');
    await until(() => f.channel.status().messagesPerMinute === 1);
    const connected = f.channel.status();
    f.statuses.push(500);
    server.socket().send(`${CHAT_TEXT} ${CHAT_AUTHOR} ${ACCESS} ${REFRESH}`);
    await until(() => f.states.includes('failing'));
    expect(f.states.slice(0, 4)).toEqual(['connecting', 'connected', 'connecting', 'failing']);
    expect(f.logs[2]).toHaveBeenCalledWith('Llegó una trama inválida de EventSub.');
    expect(f.logs[2]).toHaveBeenCalledWith('Falló una llamada a la API de Twitch.', {
      status: 500,
    });
    expect(errors).toEqual([]);
    const exposed = JSON.stringify({
      calls: f.logs.map((spy) => spy.mock.calls),
      connected,
      current: f.channel.status(),
      errors,
    });
    for (const secret of [CHAT_TEXT, CHAT_AUTHOR, ACCESS, REFRESH])
      expect(exposed).not.toContain(secret);
    expect(server.received).toEqual([]);
  });

  it('reconecta tras el plazo de silencio', async () => {
    const server = await eventSub({ keepaliveSeconds: 0.08 });
    const f = fixture({ url: server.url });
    await f.start();
    // Con un plazo tan corto la conexión cae una y otra vez: se mira el historial.
    await until(() => f.states.length >= 4);
    expect(server.sockets.length).toBeGreaterThanOrEqual(2);
    expect(f.requests(USERS_URL)).toHaveLength(1);
    expect(f.states.slice(0, 4)).toEqual(['connecting', 'connected', 'connecting', 'connected']);
  });

  it('cierra una conexión que no envía la bienvenida a tiempo', async () => {
    const server = await eventSub({ welcome: false });
    const f = fixture({ url: server.url, delays: { welcomeMs: 60, retryMinMs: 100 } });
    await f.start();
    expect(f.channel.status().state).toBe('failing');
    expect(f.requests(SUBSCRIPTIONS_URL)).toHaveLength(0);
    await until(() => server.server.clients.size === 0);
  });

  it('traslada la sesión sin volver a suscribirse y deduplica entre ambas conexiones', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    await f.start();
    notification(server.socket(), 'uno');
    await until(() => f.channel.status().messagesPerMinute === 1);
    send(server.socket(), 'session_reconnect', {
      session: { reconnect_url: `${server.url}?nueva=1` },
    });
    await until(
      () => server.sockets.length === 2 && server.socket().readyState === WebSocket.CLOSED,
    );
    notification(server.socket(1), 'uno');
    notification(server.socket(1), 'dos');
    await until(() => f.channel.status().messagesPerMinute >= 2);
    expect(f.channel.status()).toEqual({ state: 'connected', messagesPerMinute: 2 });
    expect(f.requests(SUBSCRIPTIONS_URL)).toHaveLength(1);
    expect(f.states).toEqual(['connecting', 'connected']);
    expect(server.received).toEqual([]);
  });

  it('reconecta desde cero si la dirección de traslado es inválida', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    await f.start();
    send(server.socket(), 'session_reconnect', {
      session: { reconnect_url: 'https://127.0.0.1/ws' },
    });
    await until(
      () => f.requests(SUBSCRIPTIONS_URL).length === 2 && f.channel.status().state === 'connected',
    );
    expect(f.states).toEqual(['connecting', 'connected', 'connecting', 'connected']);
  });

  it.each([
    ['authorization_revoked', 'needs-login'],
    ['user_removed', 'needs-login'],
    ['version_removed', 'failing'],
  ])('cierra la sesión revocada con %s y pasa a %s', async (status, next) => {
    const server = await eventSub();
    const f = fixture({ url: server.url, delays: { retryMinMs: 5_000, needsLoginMs: 5_000 } });
    await f.start();
    notification(server.socket(), 'uno');
    await until(() => f.channel.status().messagesPerMinute === 1);
    send(server.socket(), 'revocation', { subscription: { status } });
    await until(() => server.server.clients.size === 0);
    expect(f.channel.status()).toEqual({ state: next, messagesPerMinute: 0 });
  });

  it.each([
    [[401, 202], 'connected'],
    [[401, 401], 'failing'],
  ] as const)(
    'renueva una vez si falla la suscripción con respuestas %j',
    async (statuses, next) => {
      const server = await eventSub();
      const f = fixture({ url: server.url });
      f.statuses.push(...statuses);
      await f.start();
      expect(f.channel.status().state).toBe(next);
      expect(f.auth.renew).toHaveBeenCalledTimes(1);
      expect(f.requests(TWITCH_TOKEN_URL)).toHaveLength(1);
      expect(
        f
          .requests(SUBSCRIPTIONS_URL)
          .map((init) => new Headers(init?.headers).get('Authorization')),
      ).toEqual([`Bearer ${ACCESS}`, `Bearer ${RENEWED}`]);
    },
  );

  it('renueva una sola vez si la búsqueda del dueño recibe HTTP 401', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    f.setUsers(() =>
      f.requests(USERS_URL).length === 1
        ? new Response(null, { status: 401 })
        : Response.json({ data: [{ id: '123' }] }),
    );
    await f.start();
    expect(f.channel.status().state).toBe('connected');
    expect(f.auth.renew).toHaveBeenCalledTimes(1);
    expect(
      f.requests(USERS_URL).map((init) => new Headers(init?.headers).get('Authorization')),
    ).toEqual([`Bearer ${ACCESS}`, `Bearer ${RENEWED}`]);
  });

  it('aumenta la espera de los reintentos tras fallos HTTP seguidos', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url, delays: { retryMinMs: 55, retryMaxMs: 110 } });
    f.statuses.push(503, 503, 503);
    await f.start();
    expect(f.channel.status().state).toBe('failing');
    await until(() => f.channel.status().state === 'connected');
    const [first = 0, second = 0, third = 0, fourth = 0] = f.subscriptionTimes;
    expect(f.subscriptionTimes).toHaveLength(4);
    expect(second - first).toBeGreaterThanOrEqual(50);
    expect(third - second).toBeGreaterThanOrEqual(105);
    expect(fourth - third).toBeGreaterThanOrEqual(105);
    expect(f.requests(USERS_URL)).toHaveLength(1);
  });

  it('espacia los reintentos si la conexión cae una y otra vez nada más suscribirse', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    await f.start();
    for (let drop = 1; drop <= 3; drop++) {
      await until(() => f.states.filter((state) => state === 'connected').length === drop);
      server.socket(drop - 1).terminate();
    }
    await until(() => f.subscriptionTimes.length === 4);
    const [first = 0, second = 0, third = 0, fourth = 0] = f.subscriptionTimes;
    expect(second - first).toBeGreaterThanOrEqual(35);
    expect(third - second).toBeGreaterThanOrEqual(75);
    expect(fourth - third).toBeGreaterThanOrEqual(155);
    expect(f.requests(USERS_URL)).toHaveLength(1);
  });

  it('reconecta desde cero si la conexión del traslado no llega a servir', async () => {
    const server = await eventSub({ welcome: false });
    const f = fixture({ url: server.url, delays: { welcomeMs: 600 } });
    const welcome = (index: number) => {
      send(server.socket(index), 'session_welcome', {
        session: { id: `sesion-${String(index)}`, keepalive_timeout_seconds: 30 },
      });
    };
    const started = f.start();
    await until(() => server.sockets.length === 1);
    welcome(0);
    await started;
    send(server.socket(), 'session_reconnect', { session: { reconnect_url: server.url } });
    // La segunda conexión no saluda: pasado el plazo se deja todo y se empieza de nuevo.
    await until(() => server.sockets.length === 3);
    welcome(2);
    await until(() => f.channel.status().state === 'connected');
    expect(f.requests(SUBSCRIPTIONS_URL)).toHaveLength(2);
    expect(f.states).toEqual(['connecting', 'connected', 'connecting', 'connected']);
    await until(() => server.server.clients.size === 1);
  });

  it('deja el canal en fallo cuando Twitch no encuentra al dueño', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    f.setUsers(() => Response.json({ data: [] }));
    await f.start();
    expect(f.channel.status().state).toBe('failing');
    expect(f.logs[2]).toHaveBeenCalledWith('No existe el canal del dueño en Twitch.');
    expect(f.requests(SUBSCRIPTIONS_URL)).toHaveLength(0);
    expect(server.sockets).toHaveLength(0);
  });

  it('vuelve a conectar cuando vuelve el servidor', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    await f.start();
    await closeServer(server.server);
    await until(() => f.states.includes('failing'));
    expect(f.states.slice(0, 4)).toEqual(['connecting', 'connected', 'connecting', 'failing']);
    const restarted = await eventSub({ port: server.port });
    await until(() => f.channel.status().state === 'connected');
    expect(restarted.sockets).toHaveLength(1);
  });

  it('aborta un arranque en curso y comparte el primer intento entre llamadas a start', async () => {
    const server = await eventSub({ welcome: false });
    const f = fixture({ url: server.url, delays: { welcomeMs: 5_000 } });
    const controller = new AbortController();
    const first = f.start(controller.signal);
    const second = f.start();
    expect(second).toBe(first);
    await until(() => server.sockets.length === 1);
    const reason = new Error('Se canceló el arranque de prueba.');
    controller.abort(reason);
    await expect(first).rejects.toBe(reason);
    await until(() => server.server.clients.size === 0);
    expect(f.channel.status()).toEqual({ state: 'idle', messagesPerMinute: 0 });
    await wait(70);
    expect(server.sockets).toHaveLength(1);
    expect(f.states).toEqual(['connecting', 'idle']);

    const next = f.start();
    await until(() => server.sockets.length === 2);
    send(server.socket(1), 'session_welcome', {
      session: { id: 'sesion-nueva', keepalive_timeout_seconds: 30 },
    });
    await next;
    await f.start();
    await f.channel.stop();
    await f.channel.stop();
    await until(() => server.server.clients.size === 0);
    expect(f.states).toEqual(['connecting', 'idle', 'connecting', 'connected', 'idle']);
    const restarted = f.start();
    await until(() => server.sockets.length === 3);
    send(server.socket(2), 'session_welcome', {
      session: { id: 'sesion-tras-parar', keepalive_timeout_seconds: 30 },
    });
    await restarted;
    expect(f.channel.status().state).toBe('connected');
    expect(f.requests(USERS_URL)).toHaveLength(1);
  });

  it('valida periódicamente, tolera fallos transitorios y pide el alta si se rechaza la renovación', async () => {
    const server = await eventSub();
    const f = fixture({
      url: server.url,
      delays: { validateEveryMs: 25, needsLoginMs: 5_000 },
    });
    await f.start();
    f.setValidation(() => new Response(null, { status: 503 }));
    // La del arranque y dos más: la segunda solo sale si la primera se toleró.
    await until(() => f.requests(TWITCH_VALIDATE_URL).length >= 3);
    expect(f.channel.status().state).toBe('connected');
    expect(f.states).toEqual(['connecting', 'connected']);
    f.setValidation(() => new Response(null, { status: 401 }));
    f.auth.renew.mockRejectedValueOnce(
      new TwitchAuthError('needs-login', `Alta rechazada ${REFRESH}`),
    );
    await until(() => f.channel.status().state === 'needs-login');
    expect(f.auth.renew).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.logs.map((spy) => spy.mock.calls))).not.toContain(REFRESH);
  });

  it('renueva al validar el arranque y espera otra alta si falta el permiso de chat', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url, delays: { needsLoginMs: 20 } });
    f.setValidation(() =>
      f.requests(TWITCH_VALIDATE_URL).length === 1
        ? new Response(null, { status: 401 })
        : Response.json({
            client_id: IDENTITY.clientId,
            user_id: IDENTITY.userId,
            login: IDENTITY.login,
            scopes: [],
            expires_in: 3600,
          }),
    );
    await f.start();
    // Varios reintentos enteros: el permiso rechazado no se vuelve a probar.
    await until(() => f.auth.identity.mock.calls.length >= 4);
    expect(f.channel.status().state).toBe('needs-login');
    expect(f.auth.renew).toHaveBeenCalledTimes(1);
    expect(f.requests(TWITCH_VALIDATE_URL)).toHaveLength(2);
    expect(f.requests(USERS_URL)).toHaveLength(0);
    expect(server.sockets).toHaveLength(0);
  });

  it('tolera excepciones del aviso y deja de avisar al terminar stop', async () => {
    const server = await eventSub();
    const f = fixture({ url: server.url });
    await f.channel.stop();
    f.setCallback(() => {
      throw new Error(ACCESS);
    });
    await f.start();
    expect(f.channel.status().state).toBe('connected');
    expect(f.logs[2]).toHaveBeenCalledWith('Falló el aviso de cambio del canal de Twitch.');
    expect(JSON.stringify(f.logs.map((spy) => spy.mock.calls))).not.toContain(ACCESS);
    await f.channel.stop();
    const changes = f.onChange.mock.calls.length;
    await wait(70);
    expect(f.onChange).toHaveBeenCalledTimes(changes);
    expect(server.sockets).toHaveLength(1);
  });
});

describeChannelContract('Twitch, con un EventSub de mentira', {
  make: async () => {
    const server = await eventSub();
    return fixture({ url: server.url }).channel;
  },
  outcome: 'connected',
});

// Sin red: la función solo mira la dirección.
describe('twitchReconnectUrl', () => {
  it('acepta una dirección wss de twitch.tv', () => {
    const address = twitchReconnectUrl('wss://cell-a.eventsub.wss.twitch.tv/ws?id=1');
    expect(address?.href).toBe('wss://cell-a.eventsub.wss.twitch.tv/ws?id=1');
    // El puerto de siempre, escrito, es el mismo.
    expect(twitchReconnectUrl('wss://eventsub.wss.twitch.tv:443/ws')).toBeDefined();
  });

  it.each([
    ['no es un texto', 42],
    ['no es una dirección', 'ni una dirección'],
    ['no es un WebSocket', 'https://eventsub.wss.twitch.tv/ws'],
    ['va sin cifrar', 'ws://eventsub.wss.twitch.tv/ws'],
    ['es de un dominio que solo empieza igual', 'wss://eventsub.wss.twitch.tv.example.com/ws'],
    ['es de un dominio que solo acaba parecido', 'wss://eviltwitch.tv/ws'],
    ['es el dominio pelado', 'wss://twitch.tv/ws'],
    ['acaba en punto', 'wss://eventsub.wss.twitch.tv./ws'],
    ['lleva otro puerto', 'wss://eventsub.wss.twitch.tv:8443/ws'],
    ['lleva credenciales', 'wss://usuario:clave@eventsub.wss.twitch.tv/ws'],
    ['es de este equipo', 'wss://127.0.0.1/ws'],
  ])('rechaza la que %s', (_name, value) => {
    expect(twitchReconnectUrl(value)).toBeUndefined();
  });
});
