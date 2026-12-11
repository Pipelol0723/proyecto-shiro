/**
 * Pide, canjea, renueva y valida los permisos de Twitch para una aplicación pública.
 * Recibe la red y la espera desde fuera para probar las respuestas de Twitch sin conectarse.
 */

export const TWITCH_DEVICE_URL = 'https://id.twitch.tv/oauth2/device';
export const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
export const TWITCH_VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';

const MAX_BODY_BYTES = 64 * 1024;
/** Lo que se espera, como mucho, a que Twitch conteste una llamada. */
const REQUEST_TIMEOUT_MS = 15_000;
/** Un permiso que diga durar más que esto se renueva igual a los treinta días. */
const MAX_TOKEN_SECONDS = 30 * 24 * 60 * 60;
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** Distingue entre repetir el alta y volver a intentar una llamada. */
export class TwitchAuthError extends Error {
  constructor(
    readonly kind: 'needs-login' | 'unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'TwitchAuthError';
  }
}

export interface DeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresInSeconds: number;
  intervalSeconds: number;
}

export interface GrantedTokens {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  scopes: string[];
}

export interface TokenIdentity {
  clientId: string;
  login: string;
  userId: string;
  scopes: string[];
  expiresInSeconds: number;
}

interface Call {
  fetch: typeof fetch;
  signal: AbortSignal;
}

function httpError(status: number, kind: TwitchAuthError['kind'] = 'unavailable'): TwitchAuthError {
  const detail = kind === 'needs-login' ? 'Hay que repetir el alta.' : 'Falló la llamada a Twitch.';
  return new TwitchAuthError(kind, `HTTP ${String(status)}. ${detail}`);
}

function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}

async function send(options: Call, url: string, init: RequestInit): Promise<Response> {
  options.signal.throwIfAborted();
  // El plazo corta la petición entera, también la lectura de su cuerpo.
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  let response: Response;
  try {
    response = await options.fetch(url, { ...init, signal, redirect: 'error' });
  } catch {
    options.signal.throwIfAborted();
    throw new TwitchAuthError('unavailable', 'No se pudo conectar con Twitch.');
  }
  if (options.signal.aborted) {
    discardBody(response);
    options.signal.throwIfAborted();
  }
  return response;
}

function postForm(options: Call, url: string, fields: Record<string, string>): Promise<Response> {
  return send(options, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
}

/** Lee el cuerpo de una respuesta de Twitch como un objeto JSON, con un tope de tamaño. */
export async function readJsonObject(
  response: Response,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const body = response.body as ReadableStream<Uint8Array> | null;
  const reader = body?.getReader();
  if (reader === undefined) throw httpError(response.status);
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let content = '';
    let length = 0;
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) throw httpError(response.status);
      content += decoder.decode(value, { stream: true });
    }
    signal.throwIfAborted();
    const parsed: unknown = JSON.parse(content + decoder.decode());
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw httpError(response.status);
    }
    return parsed as Record<string, unknown>;
  } catch {
    void reader.cancel().catch(() => undefined);
    signal.throwIfAborted();
    throw httpError(response.status);
  } finally {
    reader.releaseLock();
  }
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && value.trim() !== '';
}

function isScopeList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 64 && value.every(isText);
}

function isSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** El código que teclea el dueño. Se enseña en la terminal: solo letras, cifras y guiones. */
function isUserCode(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value);
}

function isVerificationUri(value: unknown): value is string {
  if (!isText(value) || !value.startsWith('https://') || /\s/.test(value)) return false;
  const url = URL.parse(value);
  return (
    url !== null &&
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    (url.hostname === 'twitch.tv' || url.hostname.endsWith('.twitch.tv'))
  );
}

async function readGrantedTokens(response: Response, signal: AbortSignal): Promise<GrantedTokens> {
  const data = await readJsonObject(response, signal);
  const {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: expiresInSeconds,
    scope: scopes,
    token_type: tokenType,
  } = data;
  if (
    !isText(accessToken) ||
    !isText(refreshToken) ||
    !isSeconds(expiresInSeconds) ||
    expiresInSeconds === 0 ||
    !isScopeList(scopes) ||
    !isText(tokenType)
  ) {
    throw httpError(response.status);
  }
  return {
    accessToken,
    refreshToken,
    expiresInSeconds: Math.min(expiresInSeconds, MAX_TOKEN_SECONDS),
    scopes,
  };
}

export async function requestDeviceCode(
  options: Call & { clientId: string; scopes: readonly string[] },
): Promise<DeviceCode> {
  const response = await postForm(options, TWITCH_DEVICE_URL, {
    client_id: options.clientId,
    scopes: options.scopes.join(' '),
  });
  if (!response.ok) {
    discardBody(response);
    throw httpError(response.status);
  }

  const data = await readJsonObject(response, options.signal);
  const {
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: verificationUri,
    expires_in: expiresInSeconds,
    interval: intervalSeconds,
  } = data;
  if (
    !isText(deviceCode) ||
    !isUserCode(userCode) ||
    !isVerificationUri(verificationUri) ||
    !isSeconds(expiresInSeconds) ||
    expiresInSeconds === 0 ||
    !isSeconds(intervalSeconds)
  ) {
    throw httpError(response.status);
  }
  return {
    deviceCode,
    userCode,
    verificationUri,
    expiresInSeconds: Math.min(1800, expiresInSeconds),
    intervalSeconds: Math.max(1, Math.min(60, intervalSeconds)),
  };
}

/** Pregunta hasta que Twitch concede el permiso o caduca el código. */
export async function waitForDeviceTokens(
  options: Call & {
    clientId: string;
    scopes: readonly string[];
    device: DeviceCode;
    sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    now: () => number;
  },
): Promise<GrantedTokens> {
  const { device, signal } = options;
  signal.throwIfAborted();
  const deadline = options.now() + device.expiresInSeconds * 1000;
  let intervalMs = device.intervalSeconds * 1000;
  for (;;) {
    const remainingMs = deadline - options.now();
    if (remainingMs <= 0) break;
    try {
      await options.sleep(Math.min(intervalMs, remainingMs), signal);
    } catch {
      signal.throwIfAborted();
      throw new TwitchAuthError('unavailable', 'Se interrumpió la espera del alta de Twitch.');
    }
    signal.throwIfAborted();
    if (options.now() >= deadline) break;

    let response: Response;
    try {
      response = await postForm(options, TWITCH_TOKEN_URL, {
        client_id: options.clientId,
        scopes: options.scopes.join(' '),
        device_code: device.deviceCode,
        grant_type: DEVICE_GRANT,
      });
    } catch (error) {
      signal.throwIfAborted();
      // Un fallo pasajero no tira el alta: se sigue preguntando mientras el
      // código valga.
      if (error instanceof TwitchAuthError && error.kind === 'unavailable') continue;
      throw error;
    }
    if (response.ok) return readGrantedTokens(response, signal);
    if (response.status === 400) {
      let message: unknown;
      try {
        ({ message } = await readJsonObject(response, signal));
      } catch (error) {
        signal.throwIfAborted();
        // Una respuesta cortada o que no se entiende es otro fallo pasajero.
        if (error instanceof TwitchAuthError && error.kind === 'unavailable') continue;
        throw error;
      }
      if (message === 'authorization_pending') continue;
      if (message === 'slow_down') {
        intervalMs += 5000;
        continue;
      }
      if (message === 'invalid device code') throw httpError(response.status, 'needs-login');
    } else {
      discardBody(response);
      // Lo mismo si Twitch está caído o pide ir más despacio.
      if (response.status === 429 || response.status >= 500) continue;
    }
    throw httpError(response.status);
  }
  throw new TwitchAuthError('needs-login', 'Caducó el código de Twitch. Hay que repetir el alta.');
}

export async function refreshTokens(
  options: Call & { clientId: string; refreshToken: string },
): Promise<GrantedTokens> {
  const response = await postForm(options, TWITCH_TOKEN_URL, {
    grant_type: 'refresh_token',
    refresh_token: options.refreshToken,
    client_id: options.clientId,
  });
  if (!response.ok) {
    discardBody(response);
    const needsLogin = response.status === 400 || response.status === 401;
    throw httpError(response.status, needsLogin ? 'needs-login' : 'unavailable');
  }
  return readGrantedTokens(response, options.signal);
}

/** Devuelve la identidad que concedió el permiso, o `undefined` si Twitch lo rechazó. */
export async function validateToken(
  options: Call & { accessToken: string },
): Promise<TokenIdentity | undefined> {
  const response = await send(options, TWITCH_VALIDATE_URL, {
    method: 'GET',
    headers: { Authorization: `OAuth ${options.accessToken}` },
  });
  if (!response.ok) {
    discardBody(response);
    if (response.status === 401) return undefined;
    throw httpError(response.status);
  }
  const data = await readJsonObject(response, options.signal);
  const {
    client_id: clientId,
    login,
    user_id: userId,
    scopes,
    expires_in: expiresInSeconds,
  } = data;
  if (!isText(clientId) || !isText(login) || !isText(userId) || !isScopeList(scopes)) {
    throw httpError(response.status);
  }
  if (!isSeconds(expiresInSeconds)) throw httpError(response.status);
  return { clientId, login, userId, scopes, expiresInSeconds };
}
