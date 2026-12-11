/**
 * El alta de la cuenta de Shiro en Twitch, por terminal (ADR 0039 §11): pide
 * un código, espera a que alguien lo confirme en el navegador con la cuenta
 * de Shiro y guarda el permiso para el servidor.
 *
 * Pide solo leer el chat. En pantalla salen la dirección, el código corto y
 * el nombre de la cuenta: ni el código de dispositivo ni los permisos se
 * imprimen, tampoco en un error.
 */

import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  requestDeviceCode,
  TwitchAuthError,
  validateToken,
  waitForDeviceTokens,
} from './twitch-oauth.js';
import { TWITCH_TOKENS_FILENAME, writeTwitchTokens } from './twitch-tokens.js';

/** Lo único que pide el alta de D-1: leer el chat. */
export const TWITCH_LOGIN_SCOPES = ['user:read:chat'] as const;

/** Un nombre de usuario de Twitch: letras, cifras y `_`. */
const TWITCH_LOGIN_NAME = /^[A-Za-z0-9_]{1,25}$/;

export interface TwitchLoginOptions {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  now: () => number;
  /** La carpeta donde el servidor busca el archivo de permisos. */
  dir: string;
  print: (line: string) => void;
  signal: AbortSignal;
}

function readClientId(options: TwitchLoginOptions): string | undefined {
  const { values } = parseArgs({
    args: [...options.argv],
    options: { 'client-id': { type: 'string' } },
  });
  const argument = values['client-id']?.trim() ?? '';
  const clientId = argument === '' ? (options.env.TWITCH_CLIENT_ID?.trim() ?? '') : argument;
  return clientId === '' ? undefined : clientId;
}

/** Hace el alta entera. Devuelve el código de salida del proceso. */
export async function runTwitchLogin(options: TwitchLoginOptions): Promise<number> {
  const { signal, print } = options;
  let clientId: string | undefined;
  try {
    clientId = readClientId(options);
  } catch {
    print('Uso: npm run twitch:login -- --client-id <id de la aplicación de Twitch>');
    return 1;
  }
  if (clientId === undefined) {
    print('Falta el id de la aplicación de Twitch.');
    print(
      'Regístrala en https://dev.twitch.tv/console: de tipo de cliente público y con http://localhost como dirección de redirección.',
    );
    print('Después repite el alta con --client-id <id>, o con TWITCH_CLIENT_ID en el entorno.');
    return 1;
  }

  try {
    signal.throwIfAborted();
    const call = { fetch: options.fetch, signal, clientId, scopes: TWITCH_LOGIN_SCOPES };
    const device = await requestDeviceCode(call);
    const { userCode, verificationUri, deviceCode } = device;
    // La dirección llega de fuera y va a la terminal: se imprime ya
    // normalizada, sin caracteres de control.
    const address = new URL(verificationUri).href;
    // Nada de lo que se imprime puede traer dentro el código de dispositivo.
    if ([verificationUri, address, userCode].some((text) => text.includes(deviceCode))) {
      throw new TwitchAuthError(
        'unavailable',
        'HTTP 200. Twitch envió un código de alta inválido.',
      );
    }
    print(`Abre ${address} y, si te lo pide, escribe el código ${userCode}.`);
    print('Confírmalo con la cuenta de Shiro, no con la tuya: mejor en una ventana privada.');

    const granted = await waitForDeviceTokens({
      ...call,
      device,
      sleep: options.sleep,
      now: options.now,
    });
    const expiresAt = options.now() + granted.expiresInSeconds * 1000;
    const identity = await validateToken({ ...call, accessToken: granted.accessToken });
    if (identity === undefined) {
      throw new TwitchAuthError('needs-login', 'HTTP 401. Twitch rechazó el permiso del alta.');
    }
    if (
      identity.clientId !== clientId ||
      !TWITCH_LOGIN_SCOPES.every((scope) => identity.scopes.includes(scope))
    ) {
      throw new TwitchAuthError(
        'needs-login',
        'HTTP 200. El permiso de Twitch no coincide con el alta.',
      );
    }

    const { login, userId, scopes } = identity;
    // El nombre de la cuenta se imprime: tiene que ser un nombre de Twitch y
    // no traer dentro un secreto.
    if (
      !TWITCH_LOGIN_NAME.test(login) ||
      [deviceCode, granted.accessToken, granted.refreshToken].some((value) => login.includes(value))
    ) {
      throw new TwitchAuthError(
        'unavailable',
        'HTTP 200. Twitch envió datos de la cuenta inválidos.',
      );
    }
    signal.throwIfAborted();
    try {
      writeTwitchTokens(options.dir, {
        clientId,
        accessToken: granted.accessToken,
        refreshToken: granted.refreshToken,
        expiresAt,
        scopes,
        userId,
        login,
      });
    } catch {
      throw new TwitchAuthError(
        'unavailable',
        'Twitch dio el permiso, pero no se pudo guardar. Hay que repetir el alta.',
      );
    }
    const path = join(options.dir, TWITCH_TOKENS_FILENAME);
    print(`Alta hecha con la cuenta ${login}. El permiso queda en ${path}.`);
    print('Si esa no es la cuenta de Shiro, repite el alta: el permiso nuevo sustituye a este.');
    print(
      'El permiso se renueva solo mientras se usa. Tras un mes sin usarlo hay que repetir el alta.',
    );
    return 0;
  } catch (err) {
    if (signal.aborted) {
      print('Alta interrumpida.');
      return 130;
    }
    print(err instanceof TwitchAuthError ? err.message : 'No se pudo completar el alta de Twitch.');
    return 1;
  }
}
