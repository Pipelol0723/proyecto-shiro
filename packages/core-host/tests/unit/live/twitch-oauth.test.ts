/**
 * Comprueba las peticiones OAuth de Twitch y la espera del alta.
 * El transporte y el reloj de mentira permiten probar errores sin red ni temporizadores.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  refreshTokens,
  requestDeviceCode,
  TWITCH_DEVICE_URL,
  TWITCH_TOKEN_URL,
  TWITCH_VALIDATE_URL,
  TwitchAuthError,
  validateToken,
  waitForDeviceTokens,
} from '../../../src/live/twitch-oauth.js';
import type { DeviceCode } from '../../../src/live/twitch-oauth.js';

const clientId = 'app de prueba';
const scopes = ['user:read:chat', 'user:write:chat'];
const signal = new AbortController().signal;
const device: DeviceCode = {
  deviceCode: 'codigo-de-dispositivo-ficticio',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://www.twitch.tv/activate',
  expiresInSeconds: 600,
  intervalSeconds: 2,
};
const deviceResponse = {
  device_code: device.deviceCode,
  user_code: device.userCode,
  verification_uri: device.verificationUri,
  expires_in: device.expiresInSeconds,
  interval: device.intervalSeconds,
};
const granted = {
  accessToken: 'permiso-de-acceso-ficticio',
  refreshToken: 'permiso-de-renovacion-ficticio',
  expiresInSeconds: 14_400,
  scopes,
};
const grantResponse = {
  access_token: granted.accessToken,
  refresh_token: granted.refreshToken,
  expires_in: granted.expiresInSeconds,
  scope: scopes,
  token_type: 'bearer',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

function transport(...responses: Response[]) {
  const calls: {
    url: string;
    method: string | undefined;
    contentType: string | null;
    authorization: string | null;
    body: string | undefined;
  }[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method,
      contentType: headers.get('Content-Type'),
      authorization: headers.get('Authorization'),
      body: init?.body instanceof URLSearchParams ? init.body.toString() : undefined,
    });
    const response = responses.shift();
    return response === undefined
      ? Promise.reject(new Error('Petición de prueba inesperada.'))
      : Promise.resolve(response);
  };
  return { fetch, calls };
}

function clock() {
  let elapsed = 0;
  return {
    now: () => elapsed,
    sleep: vi.fn((ms: number, _signal: AbortSignal) => {
      elapsed += ms;
      return Promise.resolve();
    }),
  };
}

function post(url: string, body: string) {
  return {
    url,
    method: 'POST',
    contentType: 'application/x-www-form-urlencoded',
    authorization: null,
    body,
  };
}

describe('OAuth de Twitch', () => {
  it('pide el código con el cuerpo de formulario exacto', async () => {
    const { fetch, calls } = transport(json(deviceResponse));
    await expect(requestDeviceCode({ fetch, signal, clientId, scopes })).resolves.toEqual(device);
    expect(calls).toEqual([
      post(
        TWITCH_DEVICE_URL,
        'client_id=app+de+prueba&scopes=user%3Aread%3Achat+user%3Awrite%3Achat',
      ),
    ]);
  });

  it('acota el intervalo y la duración del código', async () => {
    const { fetch } = transport(
      json({ ...deviceResponse, interval: 0, expires_in: 3600 }),
      json({ ...deviceResponse, interval: 100 }),
    );
    const options = { fetch, signal, clientId, scopes };
    await expect(requestDeviceCode(options)).resolves.toMatchObject({
      intervalSeconds: 1,
      expiresInSeconds: 1800,
    });
    await expect(requestDeviceCode(options)).resolves.toMatchObject({ intervalSeconds: 60 });
  });

  it('espera dos confirmaciones pendientes y canjea el código con el formulario exacto', async () => {
    const { fetch, calls } = transport(
      json({ status: 400, message: 'authorization_pending' }, 400),
      json({ status: 400, message: 'authorization_pending' }, 400),
      json(grantResponse),
    );
    const { now, sleep } = clock();
    await expect(
      waitForDeviceTokens({ fetch, signal, clientId, scopes, device, now, sleep }),
    ).resolves.toEqual(granted);
    expect(sleep.mock.calls).toEqual(Array.from({ length: 3 }, () => [2000, signal]));
    const body =
      'client_id=app+de+prueba&scopes=user%3Aread%3Achat+user%3Awrite%3Achat&' +
      'device_code=codigo-de-dispositivo-ficticio&' +
      'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code';
    expect(calls).toEqual(Array.from({ length: 3 }, () => post(TWITCH_TOKEN_URL, body)));
  });

  it('suma cinco segundos al intervalo después de que Twitch pide esperar más', async () => {
    const { fetch } = transport(
      json({ message: 'slow_down' }, 400),
      json({ message: 'authorization_pending' }, 400),
      json(grantResponse),
    );
    const { now, sleep } = clock();
    await expect(
      waitForDeviceTokens({ fetch, signal, clientId, scopes, device, now, sleep }),
    ).resolves.toEqual(granted);
    expect(sleep.mock.calls).toEqual([
      [2000, signal],
      [7000, signal],
      [7000, signal],
    ]);
  });

  it('deja de preguntar al vencer el plazo local', async () => {
    const { fetch, calls } = transport(json({ message: 'authorization_pending' }, 400));
    const { now, sleep } = clock();
    await expect(
      waitForDeviceTokens({
        fetch,
        signal,
        clientId,
        scopes,
        device: { ...device, expiresInSeconds: 3 },
        now,
        sleep,
      }),
    ).rejects.toMatchObject({ kind: 'needs-login' });
    expect(calls).toHaveLength(1);
    expect(sleep.mock.calls).toEqual([
      [2000, signal],
      [1000, signal],
    ]);
  });

  it('pide repetir el alta si Twitch rechaza el código de dispositivo', async () => {
    const { fetch } = transport(json({ message: 'invalid device code' }, 400));
    await expect(
      waitForDeviceTokens({ fetch, signal, clientId, scopes, device, ...clock() }),
    ).rejects.toMatchObject({ kind: 'needs-login', message: 'HTTP 400. Hay que repetir el alta.' });
  });

  it('renueva con el formulario exacto de una aplicación pública', async () => {
    const { fetch, calls } = transport(json(grantResponse));
    await expect(
      refreshTokens({ fetch, signal, clientId, refreshToken: 'anterior+/=' }),
    ).resolves.toEqual(granted);
    expect(calls).toEqual([
      post(
        TWITCH_TOKEN_URL,
        'grant_type=refresh_token&refresh_token=anterior%2B%2F%3D&client_id=app+de+prueba',
      ),
    ]);
  });

  it.each([
    [400, 'needs-login'],
    [401, 'needs-login'],
    [429, 'unavailable'],
    [503, 'unavailable'],
  ])('clasifica el fallo de renovación HTTP %i', async (status, kind) => {
    const { fetch } = transport(json({ message: 'Fallo de prueba.' }, status));
    await expect(
      refreshTokens({ fetch, signal, clientId, refreshToken: granted.refreshToken }),
    ).rejects.toMatchObject({ kind });
  });

  it('valida con el permiso en la cabecera y devuelve undefined para HTTP 401', async () => {
    const { fetch, calls } = transport(
      json({ client_id: clientId, login: 'shiro', user_id: '42', scopes, expires_in: 123 }),
      json({ message: 'Permiso vencido.' }, 401),
    );
    const options = { fetch, signal, accessToken: granted.accessToken };
    await expect(validateToken(options)).resolves.toEqual({
      clientId,
      login: 'shiro',
      userId: '42',
      scopes,
      expiresInSeconds: 123,
    });
    await expect(validateToken(options)).resolves.toBeUndefined();
    expect(calls).toEqual(
      Array.from({ length: 2 }, () => ({
        url: TWITCH_VALIDATE_URL,
        method: 'GET',
        contentType: null,
        authorization: `OAuth ${granted.accessToken}`,
        body: undefined,
      })),
    );
  });

  it.each(['http://twitch.tv', 'https://twitch.tv.ejemplo.test', 'https://ejemplo.test/twitch.tv'])(
    'rechaza un enlace de verificación que carece de un host HTTPS de Twitch',
    async (verificationUri) => {
      const { fetch } = transport(json({ ...deviceResponse, verification_uri: verificationUri }));
      await expect(requestDeviceCode({ fetch, signal, clientId, scopes })).rejects.toMatchObject({
        kind: 'unavailable',
        message: 'HTTP 200. Falló la llamada a Twitch.',
      });
    },
  );

  it('rechaza respuestas HTTP 200 mal formadas o de más de 64 KiB', async () => {
    const { fetch } = transport(
      json({ ...grantResponse, scope: 'user:read:chat' }),
      json({ ...grantResponse, extra: 'á'.repeat(32 * 1024) }),
      new Response('{'),
    );
    const options = { fetch, signal, clientId, refreshToken: granted.refreshToken };
    for (let index = 0; index < 3; index++) {
      await expect(refreshTokens(options)).rejects.toMatchObject({
        kind: 'unavailable',
        message: 'HTTP 200. Falló la llamada a Twitch.',
      });
    }
  });

  it('omite los permisos y el código de dispositivo de los errores de red y de Twitch', async () => {
    const privateValues = [device.deviceCode, granted.accessToken, granted.refreshToken];
    const message = privateValues.join(' ');
    const offline: typeof fetch = () => Promise.reject(new Error(message));
    const { fetch } = transport(json({ status: 400, message }, 400), json({ message }, 503));
    const failures = [
      () => waitForDeviceTokens({ fetch, signal, clientId, scopes, device, ...clock() }),
      () => refreshTokens({ fetch, signal, clientId, refreshToken: granted.refreshToken }),
      () => validateToken({ fetch: offline, signal, accessToken: granted.accessToken }),
    ];
    expect.assertions(12);
    for (const call of failures) {
      try {
        await call();
      } catch (err) {
        expect(err).toBeInstanceOf(TwitchAuthError);
        if (!(err instanceof TwitchAuthError)) throw err;
        expect(err.kind).toBe('unavailable');
        expect(privateValues.some((value) => err.message.includes(value))).toBe(false);
        expect(err.message).toMatch(/^(HTTP (400|503)\.|No se pudo conectar con Twitch\.)/);
      }
    }
  });

  it('un «todavía no» que llega cortado no tira el alta', async () => {
    const { fetch } = transport(
      new Response('{"message": "authorization_pen', { status: 400 }),
      json(grantResponse),
    );
    const { now, sleep } = clock();
    await expect(
      waitForDeviceTokens({ fetch, signal, clientId, scopes, device, now, sleep }),
    ).resolves.toEqual(granted);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('sigue preguntando si Twitch falla un momento durante el alta', async () => {
    const answers: (Response | Error)[] = [
      json({ message: 'Fallo de prueba.' }, 503),
      new Error('Sin red.'),
      json({ message: 'Demasiadas peticiones.' }, 429),
      json(grantResponse),
    ];
    const fetch: typeof globalThis.fetch = () => {
      const next = answers.shift();
      return next instanceof Response
        ? Promise.resolve(next)
        : Promise.reject(next ?? new Error('Petición de prueba inesperada.'));
    };
    const { now, sleep } = clock();
    await expect(
      waitForDeviceTokens({ fetch, signal, clientId, scopes, device, now, sleep }),
    ).resolves.toEqual(granted);
    expect(sleep).toHaveBeenCalledTimes(4);
  });

  it('rechaza un código de usuario con algo más que letras, cifras y guiones', async () => {
    const { fetch } = transport(json({ ...deviceResponse, user_code: 'ABCD\u001b[2J' }));
    await expect(requestDeviceCode({ fetch, signal, clientId, scopes })).rejects.toMatchObject({
      kind: 'unavailable',
    });
  });

  it('acota a treinta días un permiso que dice durar más', async () => {
    const { fetch } = transport(json({ ...grantResponse, expires_in: 9e15 }));
    await expect(
      refreshTokens({ fetch, signal, clientId, refreshToken: granted.refreshToken }),
    ).resolves.toMatchObject({ expiresInSeconds: 30 * 24 * 60 * 60 });
  });

  it.each([-1, 0, 1.5, '14400', null])(
    'rechaza una caducidad que no es un número de segundos (%s)',
    async (expiresIn) => {
      const { fetch } = transport(json({ ...grantResponse, expires_in: expiresIn }));
      await expect(
        refreshTokens({ fetch, signal, clientId, refreshToken: granted.refreshToken }),
      ).rejects.toMatchObject({ kind: 'unavailable' });
    },
  );

  it('no espera a Twitch más que su plazo', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new Error('Plazo.')));
    const fetch: typeof globalThis.fetch = (_input, init) =>
      init?.signal?.aborted === true
        ? Promise.reject(new Error('Petición cortada.'))
        : Promise.resolve(json(deviceResponse));
    try {
      await expect(requestDeviceCode({ fetch, signal, clientId, scopes })).rejects.toMatchObject({
        kind: 'unavailable',
        message: 'No se pudo conectar con Twitch.',
      });
      expect(AbortSignal.timeout).toHaveBeenCalledWith(15_000);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('propaga el motivo de la señal si se aborta antes o durante la petición', async () => {
    const controller = new AbortController();
    const reason = new Error('Cancelado desde la prueba.');
    const fetch = vi.fn<typeof globalThis.fetch>(() => {
      controller.abort(reason);
      return Promise.reject(new Error('Fallo de transporte.'));
    });
    const options = { fetch, signal: controller.signal, clientId, scopes };
    await expect(requestDeviceCode(options)).rejects.toBe(reason);
    await expect(requestDeviceCode(options)).rejects.toBe(reason);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
