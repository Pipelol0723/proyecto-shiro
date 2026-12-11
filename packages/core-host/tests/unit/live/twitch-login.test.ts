/**
 * El alta de Twitch por terminal, con un Twitch de mentira: sin red, sin
 * esperas y con una carpeta temporal por prueba.
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runTwitchLogin, type TwitchLoginOptions } from '../../../src/live/twitch-login.js';
import {
  TWITCH_DEVICE_URL,
  TWITCH_TOKEN_URL,
  TWITCH_VALIDATE_URL,
} from '../../../src/live/twitch-oauth.js';
import { readTwitchTokens, TWITCH_TOKENS_FILENAME } from '../../../src/live/twitch-tokens.js';

const CLIENT_ID = 'app-de-prueba';
const DEVICE_CODE = 'codigo-de-dispositivo-ficticio';
const ACCESS = 'permiso-de-acceso-ficticio';
const REFRESH = 'permiso-de-renovacion-ficticio';
const SECRETS = [DEVICE_CODE, ACCESS, REFRESH];
const START = 1_800_000_000_000;

const deviceResponse = {
  device_code: DEVICE_CODE,
  user_code: 'ABCDEFGH',
  verification_uri: 'https://www.twitch.tv/activate?public=true&device-code=ABCDEFGH',
  expires_in: 600,
  interval: 5,
};
const grantResponse = {
  access_token: ACCESS,
  refresh_token: REFRESH,
  expires_in: 14_400,
  scope: ['user:read:chat'],
  token_type: 'bearer',
};
const identityResponse = {
  client_id: CLIENT_ID,
  login: 'shiro_prueba',
  user_id: '1234',
  scopes: ['user:read:chat'],
  expires_in: 14_400,
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

const pending = (): Response => json({ status: 400, message: 'authorization_pending' }, 400);

interface Replies {
  device?: () => Response;
  /** Una respuesta por cada vez que el alta pregunta si ya se confirmó. */
  token?: (() => Response)[];
  validate?: () => Response;
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shiro-twitch-login-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Monta el alta contra un Twitch de mentira y apunta lo que pide e imprime. */
function setup(replies: Replies = {}, options: Partial<TwitchLoginOptions> = {}) {
  const calls: { url: string; body: URLSearchParams; authorization: string | null }[] = [];
  const lines: string[] = [];
  const token = replies.token ?? [pending, () => json(grantResponse)];
  let elapsed = 0;
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({
      url,
      body: init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(),
      authorization: new Headers(init?.headers).get('Authorization'),
    });
    let reply: (() => Response) | undefined;
    if (url === TWITCH_DEVICE_URL) reply = replies.device ?? (() => json(deviceResponse));
    if (url === TWITCH_TOKEN_URL) reply = token.shift();
    if (url === TWITCH_VALIDATE_URL) reply = replies.validate ?? (() => json(identityResponse));
    return reply === undefined
      ? Promise.reject(new Error('Petición de prueba inesperada.'))
      : Promise.resolve(reply());
  };
  const run = (): Promise<number> =>
    runTwitchLogin({
      argv: ['--client-id', CLIENT_ID],
      env: {},
      fetch,
      sleep: (ms) => {
        elapsed += ms;
        return Promise.resolve();
      },
      now: () => START + elapsed,
      dir,
      print: (line) => void lines.push(line),
      signal: new AbortController().signal,
      ...options,
    });
  return { run, calls, lines, printed: () => lines.join('\n') };
}

const saved = (): boolean => existsSync(join(dir, TWITCH_TOKENS_FILENAME));

describe('runTwitchLogin', () => {
  it('hace el alta: enseña la dirección y el código, espera y guarda el permiso', async () => {
    const { run, calls, lines, printed } = setup();

    expect(await run()).toBe(0);

    expect(calls.map(({ url }) => url)).toStrictEqual([
      TWITCH_DEVICE_URL,
      TWITCH_TOKEN_URL,
      TWITCH_TOKEN_URL,
      TWITCH_VALIDATE_URL,
    ]);
    expect(lines[0]).toContain(deviceResponse.verification_uri);
    expect(lines[0]).toContain(deviceResponse.user_code);
    expect(printed()).toContain('la cuenta de Shiro');
    expect(printed()).toContain('shiro_prueba');
    // Preguntó dos veces, con la espera que dijo Twitch entre una y otra.
    expect(readTwitchTokens(dir)).toStrictEqual({
      clientId: CLIENT_ID,
      accessToken: ACCESS,
      refreshToken: REFRESH,
      expiresAt: START + 10_000 + 14_400_000,
      scopes: ['user:read:chat'],
      userId: '1234',
      login: 'shiro_prueba',
    });
  });

  it('pide solo leer el chat, y con el id de la aplicación', async () => {
    const { run, calls } = setup();
    await run();
    for (const { body } of calls.slice(0, 3)) {
      expect(body.get('client_id')).toBe(CLIENT_ID);
      expect(body.get('scopes')).toBe('user:read:chat');
    }
    expect(calls[3]?.authorization).toBe(`OAuth ${ACCESS}`);
  });

  it('no imprime el código de dispositivo ni los permisos', async () => {
    const { run, printed } = setup();
    await run();
    for (const secret of SECRETS) expect(printed()).not.toContain(secret);
  });

  it('sin el id de la aplicación dice cómo conseguirlo y no llama a Twitch', async () => {
    const { run, calls, printed } = setup({}, { argv: [] });
    expect(await run()).toBe(1);
    expect(printed()).toContain('https://dev.twitch.tv/console');
    expect(printed()).toContain('--client-id');
    expect(calls).toStrictEqual([]);
    expect(saved()).toBe(false);
  });

  it('el id vale también desde el entorno, y el del argumento manda', async () => {
    const fromEnv = setup({}, { argv: [], env: { TWITCH_CLIENT_ID: ` ${CLIENT_ID} ` } });
    expect(await fromEnv.run()).toBe(0);
    expect(fromEnv.calls[0]?.body.get('client_id')).toBe(CLIENT_ID);

    const both = setup({}, { env: { TWITCH_CLIENT_ID: 'otra-app' } });
    await both.run();
    expect(both.calls[0]?.body.get('client_id')).toBe(CLIENT_ID);
  });

  it('con --client-id sin valor dice cómo se usa y no llama a Twitch', async () => {
    const { run, calls, printed } = setup({}, { argv: ['--client-id'] });
    expect(await run()).toBe(1);
    expect(printed()).toContain('npm run twitch:login');
    expect(calls).toStrictEqual([]);
  });

  it('con un argumento que no existe dice cómo se usa y no llama a Twitch', async () => {
    const { run, calls, printed } = setup({}, { argv: ['--cliente', CLIENT_ID] });
    expect(await run()).toBe(1);
    expect(printed()).toContain('npm run twitch:login');
    expect(calls).toStrictEqual([]);
  });

  it.each([
    ['es de otra aplicación', { ...identityResponse, client_id: 'otra-app' }],
    ['no deja leer el chat', { ...identityResponse, scopes: ['user:read:email'] }],
  ])('si el permiso %s, no guarda nada', async (_name, identity) => {
    const { run, printed } = setup({ validate: () => json(identity) });
    expect(await run()).toBe(1);
    expect(printed()).toContain('no coincide con el alta');
    expect(saved()).toBe(false);
    for (const secret of SECRETS) expect(printed()).not.toContain(secret);
  });

  it('si Twitch rechaza el permiso recién dado, no guarda nada', async () => {
    const { run, printed } = setup({ validate: () => json({ status: 401 }, 401) });
    expect(await run()).toBe(1);
    expect(printed()).toContain('rechazó el permiso');
    expect(saved()).toBe(false);
  });

  it('si el nombre de la cuenta trae dentro un permiso, ni lo imprime ni guarda nada', async () => {
    // Un permiso con forma de nombre de Twitch: solo lo para buscarlo dentro.
    const access = 'accesoficticio';
    const { run, printed } = setup({
      token: [() => json({ ...grantResponse, access_token: access })],
      validate: () => json({ ...identityResponse, login: `x${access}x` }),
    });
    expect(await run()).toBe(1);
    expect(printed()).not.toContain(access);
    expect(saved()).toBe(false);
  });

  it('si la dirección trae dentro el código de dispositivo, no la imprime', async () => {
    const device = {
      ...deviceResponse,
      verification_uri: `https://www.twitch.tv/activate?c=${DEVICE_CODE}`,
    };
    const { run, printed, calls } = setup({ device: () => json(device) });
    expect(await run()).toBe(1);
    expect(printed()).not.toContain(DEVICE_CODE);
    expect(calls.map(({ url }) => url)).toStrictEqual([TWITCH_DEVICE_URL]);
  });

  it('si no puede guardar el permiso, lo dice sin enseñarlo', async () => {
    // Una carpeta que no puede existir: su ruta pasa por un archivo.
    const file = join(dir, 'archivo');
    writeFileSync(file, '');
    const { run, printed } = setup({}, { dir: join(file, 'dentro') });
    expect(await run()).toBe(1);
    expect(printed()).toContain('no se pudo guardar');
    for (const secret of SECRETS) expect(printed()).not.toContain(secret);
  });

  it('si el nombre de la cuenta no es un nombre de Twitch, ni lo imprime ni guarda nada', async () => {
    const identity = { ...identityResponse, login: 'shiro\u001b[2J' };
    const { run, printed } = setup({ validate: () => json(identity) });
    expect(await run()).toBe(1);
    expect(printed()).not.toContain('\u001b');
    expect(saved()).toBe(false);
  });

  it('la dirección se imprime sin caracteres de control', async () => {
    const device = {
      ...deviceResponse,
      verification_uri: 'https://www.twitch.tv/activate?c=\u001b[2J',
    };
    const { run, lines } = setup({ device: () => json(device) });
    expect(await run()).toBe(0);
    expect(lines[0]).toContain('https://www.twitch.tv/activate?c=%1B[2J');
    expect(lines.join('\n')).not.toContain('\u001b');
  });

  it('si Twitch no contesta bien, lo dice sin detalles y no guarda nada', async () => {
    const { run, lines } = setup({ device: () => json({ secreto: DEVICE_CODE }, 500) });
    expect(await run()).toBe(1);
    expect(lines).toStrictEqual(['HTTP 500. Falló la llamada a Twitch.']);
    expect(saved()).toBe(false);
  });

  it('si nadie confirma el código a tiempo, dice que hay que repetir el alta', async () => {
    const { run, printed, calls } = setup({ token: Array.from({ length: 200 }, () => pending) });
    expect(await run()).toBe(1);
    expect(printed()).toContain('Caducó el código');
    // Diez minutos a una pregunta cada cinco segundos, sin pasarse.
    expect(calls.length).toBeLessThanOrEqual(121);
    expect(saved()).toBe(false);
  });

  it('si se interrumpe mientras espera, sale con 130 y no guarda nada', async () => {
    const controller = new AbortController();
    const { run, calls } = setup(
      {},
      {
        signal: controller.signal,
        sleep: () => {
          controller.abort();
          return Promise.reject(new Error('interrumpido'));
        },
      },
    );
    expect(await run()).toBe(130);
    expect(calls.map(({ url }) => url)).toStrictEqual([TWITCH_DEVICE_URL]);
    expect(saved()).toBe(false);
  });

  it('si se interrumpe mientras comprueba el permiso, sale con 130 y no guarda nada', async () => {
    const controller = new AbortController();
    const { run, printed } = setup(
      {
        validate: () => {
          controller.abort();
          return json(identityResponse);
        },
      },
      { signal: controller.signal },
    );
    expect(await run()).toBe(130);
    expect(printed()).toContain('Alta interrumpida');
    expect(saved()).toBe(false);
    for (const secret of SECRETS) expect(printed()).not.toContain(secret);
  });

  it('un alta nueva sustituye al permiso anterior', async () => {
    await setup().run();
    const again = setup({
      token: [() => json({ ...grantResponse, access_token: 'otro-acceso-ficticio' })],
      validate: () => json({ ...identityResponse, login: 'otra_cuenta', user_id: '5678' }),
    });
    expect(await again.run()).toBe(0);
    expect(readTwitchTokens(dir)).toMatchObject({
      accessToken: 'otro-acceso-ficticio',
      login: 'otra_cuenta',
      userId: '5678',
    });
  });
});
