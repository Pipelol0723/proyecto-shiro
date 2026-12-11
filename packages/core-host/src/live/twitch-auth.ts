/**
 * Entrega al servidor un permiso de acceso vigente para la cuenta dada de alta.
 * Comparte la renovación para usar una sola vez el permiso que entrega Twitch.
 *
 * Twitch gasta el permiso de renovación al usarlo: desde ese momento solo vale
 * el par que devuelve. Si ese par no se puede guardar, no se tira: se conserva
 * en memoria, se sigue entregando y se vuelve a intentar guardar en cada
 * llamada. Solo se descarta si el dueño borra o rehace el alta.
 */

import type { Logger } from '@proyecto-shiro/core';
import { refreshTokens, TwitchAuthError } from './twitch-oauth.js';
import { hasTwitchTokensFile, readTwitchTokens, writeTwitchTokens } from './twitch-tokens.js';
import type { TwitchTokens } from './twitch-tokens.js';

const RENEW_BEFORE_MS = 5 * 60 * 1000;
const RENEW_TIMEOUT_MS = 15 * 1000;

export interface TwitchIdentity {
  clientId: string;
  userId: string;
  login: string;
  scopes: readonly string[];
}

export interface TwitchAuth {
  /** Lee del archivo quién hizo el alta. */
  identity(): TwitchIdentity | undefined;
  /** Entrega un permiso vigente y lo renueva si faltan menos de cinco minutos. */
  accessToken(signal: AbortSignal): Promise<string>;
  /** Fuerza la renovación, por ejemplo si Twitch devuelve HTTP 401. */
  renew(signal: AbortSignal): Promise<string>;
}

async function waitForRenewal(renewal: Promise<string>, signal: AbortSignal): Promise<string> {
  let abort: (() => void) | undefined;
  const canceled = new Promise<void>((resolve) => {
    abort = () => {
      resolve();
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    const token = await Promise.race([renewal, canceled]);
    signal.throwIfAborted();
    if (token === undefined)
      throw new TwitchAuthError('unavailable', 'Se interrumpió la renovación.');
    return token;
  } finally {
    if (abort !== undefined) signal.removeEventListener('abort', abort);
  }
}

export function createTwitchAuth(options: {
  dir: string;
  fetch: typeof fetch;
  now?: () => number;
  logger?: Pick<Logger, 'warn'>;
  /** Para las pruebas: cómo se guarda el archivo. */
  write?: typeof writeTwitchTokens;
}): TwitchAuth {
  const { dir, logger } = options;
  const now = options.now ?? Date.now;
  const write = options.write ?? writeTwitchTokens;
  let renewal: Promise<string> | undefined;
  let rejected: { refreshToken: string; error: TwitchAuthError } | undefined;
  /**
   * Un par que Twitch concedió y que no se pudo guardar. `spent` es el permiso
   * de renovación que sigue en el archivo, ya gastado.
   */
  let unsaved: { spent: string; tokens: TwitchTokens } | undefined;

  /**
   * Si el archivo sigue con ese permiso de renovación. Un archivo que está
   * pero no se deja leer cuenta como que sí: solo borrarlo o cambiarlo por
   * otra alta es cosa del dueño.
   */
  function fileStillHas(refreshToken: string): boolean {
    const stored = readTwitchTokens(dir);
    return stored === undefined ? hasTwitchTokensFile(dir) : stored.refreshToken === refreshToken;
  }

  function readCurrent(): TwitchTokens | undefined {
    if (unsaved !== undefined) {
      if (fileStillHas(unsaved.spent)) return unsaved.tokens;
      // El dueño borró o rehízo el alta: manda lo que hizo él.
      unsaved = undefined;
    }
    const current = readTwitchTokens(dir);
    if (current?.refreshToken !== rejected?.refreshToken) rejected = undefined;
    return current;
  }

  function save(tokens: TwitchTokens, spent: string): void {
    try {
      write(dir, tokens);
      unsaved = undefined;
    } catch {
      if (unsaved === undefined) {
        logger?.warn(
          'No se pudo guardar el permiso renovado de Twitch. Se sigue usando y se volverá a intentar.',
        );
      }
      unsaved = { spent, tokens };
    }
  }

  async function rotate(current: TwitchTokens): Promise<string> {
    // Lo que tiene el archivo: este par o, si no se pudo guardar, el anterior.
    const spent = unsaved?.spent ?? current.refreshToken;
    const signal = AbortSignal.timeout(RENEW_TIMEOUT_MS);
    let granted;
    try {
      granted = await refreshTokens({
        fetch: options.fetch,
        signal,
        clientId: current.clientId,
        refreshToken: current.refreshToken,
      });
    } catch (err) {
      if (signal.aborted) {
        throw new TwitchAuthError(
          'unavailable',
          'Se agotó la espera al renovar el permiso de Twitch.',
        );
      }
      if (err instanceof TwitchAuthError && err.kind === 'needs-login') {
        rejected = { refreshToken: current.refreshToken, error: err };
      }
      throw err;
    }

    // Si el dueño borró o rehízo el alta mientras tanto, manda lo que hizo él:
    // lo renovado se descarta y el archivo no se vuelve a crear.
    if (!fileStillHas(spent)) {
      unsaved = undefined;
      throw new TwitchAuthError('unavailable', 'El alta de Twitch cambió durante la renovación.');
    }
    save(
      {
        ...current,
        accessToken: granted.accessToken,
        refreshToken: granted.refreshToken,
        expiresAt: now() + granted.expiresInSeconds * 1000,
        scopes: granted.scopes,
      },
      spent,
    );
    return granted.accessToken;
  }

  async function getAccessToken(signal: AbortSignal, forceRenewal: boolean): Promise<string> {
    signal.throwIfAborted();
    const current = readCurrent();
    if (current === undefined) {
      throw new TwitchAuthError('needs-login', 'Hay que dar de alta la cuenta de Twitch.');
    }
    if (rejected !== undefined) throw rejected.error;
    if (renewal !== undefined) return waitForRenewal(renewal, signal);
    // Un par que no se pudo guardar: otro intento antes de seguir.
    if (unsaved !== undefined) save(unsaved.tokens, unsaved.spent);
    if (!forceRenewal && current.expiresAt - now() >= RENEW_BEFORE_MS) return current.accessToken;

    renewal = rotate(current).finally(() => {
      renewal = undefined;
    });
    return waitForRenewal(renewal, signal);
  }

  return {
    identity() {
      const current = readCurrent();
      if (current === undefined) return undefined;
      const { clientId, userId, login, scopes } = current;
      return { clientId, userId, login, scopes };
    },
    accessToken: (signal) => getAccessToken(signal, false),
    renew: (signal) => getAccessToken(signal, true),
  };
}
