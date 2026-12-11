/**
 * Comprueba cómo el servidor entrega y renueva el permiso de Twitch.
 * Usa archivos temporales y respuestas de mentira para observar cuándo se guarda cada par.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTwitchAuth } from '../../../src/live/twitch-auth.js';
import { TWITCH_TOKEN_URL } from '../../../src/live/twitch-oauth.js';
import {
  readTwitchTokens,
  TWITCH_TOKENS_FILENAME,
  writeTwitchTokens,
} from '../../../src/live/twitch-tokens.js';
import type { TwitchTokens } from '../../../src/live/twitch-tokens.js';

const now = () => 1_800_000_000_000;
const signal = new AbortController().signal;
const tokens: TwitchTokens = {
  clientId: 'app-de-prueba',
  accessToken: 'acceso-anterior',
  refreshToken: 'renovacion-anterior',
  expiresAt: now() + 10 * 60 * 1000,
  scopes: ['user:read:chat'],
  userId: '42',
  login: 'shiro_prueba',
};
const rotated: TwitchTokens = {
  ...tokens,
  accessToken: 'acceso-nuevo',
  refreshToken: 'renovacion-nueva',
  expiresAt: now() + 14_400 * 1000,
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shiro-twitch-auth-'));
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

function granted(): Response {
  return new Response(
    JSON.stringify({
      access_token: rotated.accessToken,
      refresh_token: rotated.refreshToken,
      expires_in: 14_400,
      scope: rotated.scopes,
      token_type: 'bearer',
    }),
  );
}

/** Un disco que no deja escribir hasta que se le dice. */
function flakyWrite() {
  const disk = { broken: true };
  const write: typeof writeTwitchTokens = (target, value) => {
    if (disk.broken) throw new Error('El disco no deja escribir.');
    writeTwitchTokens(target, value);
  };
  return { disk, write };
}

function pendingResponse() {
  let respond = (): void => {
    throw new Error('Falta inicializar la respuesta de prueba.');
  };
  const response = new Promise<Response>((resolve) => {
    respond = () => {
      resolve(granted());
    };
  });
  const fetch = vi.fn<typeof globalThis.fetch>(() => response);
  return { fetch, respond };
}

describe('permiso de Twitch del servidor', () => {
  it('pide el alta si no hay archivo y no llama a Twitch', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const auth = createTwitchAuth({ dir, fetch, now });
    expect(auth.identity()).toBeUndefined();
    await expect(auth.accessToken(signal)).rejects.toMatchObject({ kind: 'needs-login' });
    await expect(auth.renew(signal)).rejects.toMatchObject({ kind: 'needs-login' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('usa el permiso vigente y vuelve a leer la identidad en cada llamada', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const auth = createTwitchAuth({ dir, fetch, now });
    writeTwitchTokens(dir, tokens);
    expect(auth.identity()).toEqual({
      clientId: tokens.clientId,
      userId: '42',
      login: tokens.login,
      scopes: tokens.scopes,
    });
    await expect(auth.accessToken(signal)).resolves.toBe(tokens.accessToken);

    writeTwitchTokens(dir, { ...tokens, login: 'shiro_actualizado' });
    expect(auth.identity()?.login).toBe('shiro_actualizado');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('renueva el permiso que va a caducar y guarda el par antes de entregarlo', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(granted()));
    const auth = createTwitchAuth({ dir, fetch, now });
    writeTwitchTokens(dir, { ...tokens, expiresAt: now() + 5 * 60 * 1000 - 1 });

    await expect(auth.accessToken(signal)).resolves.toBe(rotated.accessToken);
    expect(readTwitchTokens(dir)).toEqual(rotated);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe(TWITCH_TOKEN_URL);
    const request = fetch.mock.calls[0]?.[1];
    expect(request?.method).toBe('POST');
    expect(new Headers(request?.headers).get('Content-Type')).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(request?.body).toEqual(
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refreshToken,
        client_id: tokens.clientId,
      }),
    );
  });

  it('comparte una sola petición entre dos renovaciones simultáneas', async () => {
    const { fetch, respond } = pendingResponse();
    const auth = createTwitchAuth({ dir, fetch, now });
    writeTwitchTokens(dir, tokens);

    const first = auth.renew(signal);
    const second = auth.renew(signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    respond();
    await expect(Promise.all([first, second])).resolves.toEqual([
      rotated.accessToken,
      rotated.accessToken,
    ]);
    expect(readTwitchTokens(dir)).toEqual(rotated);
  });

  it('recuerda el rechazo aunque el acceso parezca vigente y lo olvida con otro par', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 400 }))
      .mockImplementationOnce(() => Promise.resolve(granted()));
    const auth = createTwitchAuth({ dir, fetch, now });
    writeTwitchTokens(dir, tokens);

    await expect(auth.renew(signal)).rejects.toMatchObject({ kind: 'needs-login' });
    writeTwitchTokens(dir, { ...tokens, login: 'shiro_actualizado' });
    await expect(auth.accessToken(signal)).rejects.toMatchObject({ kind: 'needs-login' });
    await expect(auth.renew(signal)).rejects.toMatchObject({ kind: 'needs-login' });
    expect(fetch).toHaveBeenCalledTimes(1);

    writeTwitchTokens(dir, { ...tokens, refreshToken: 'renovacion-de-otro-par' });
    await expect(auth.renew(signal)).resolves.toBe(rotated.accessToken);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('si el archivo se borra durante la renovación, no lo vuelve a crear', async () => {
    writeTwitchTokens(dir, { ...tokens, expiresAt: now() });
    const { fetch, respond } = pendingResponse();
    const auth = createTwitchAuth({ dir, fetch, now });

    const renewal = auth.accessToken(signal);
    rmSync(join(dir, TWITCH_TOKENS_FILENAME));
    respond();

    await expect(renewal).rejects.toMatchObject({ kind: 'unavailable' });
    expect(readTwitchTokens(dir)).toBeUndefined();
    await expect(auth.accessToken(signal)).rejects.toMatchObject({ kind: 'needs-login' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('si el archivo no se deja leer tras renovar, guarda el par igualmente', async () => {
    writeTwitchTokens(dir, { ...tokens, expiresAt: now() });
    const fetch = vi.fn<typeof globalThis.fetch>(() => {
      // Como si otro programa lo tuviera a medias: está, pero no se entiende.
      writeFileSync(join(dir, TWITCH_TOKENS_FILENAME), '{');
      return Promise.resolve(granted());
    });
    const auth = createTwitchAuth({ dir, fetch, now });

    await expect(auth.accessToken(signal)).resolves.toBe(rotated.accessToken);
    expect(readTwitchTokens(dir)).toEqual(rotated);
  });

  it('si no puede guardar el par nuevo, lo sigue usando y lo guarda en cuanto puede', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(granted()));
    const warn = vi.fn();
    const { disk, write } = flakyWrite();
    writeTwitchTokens(dir, { ...tokens, expiresAt: now() });
    const auth = createTwitchAuth({ dir, fetch, now, write, logger: { warn } });

    // Twitch ya gastó el permiso de renovación anterior: el par nuevo no se tira.
    await expect(auth.accessToken(signal)).resolves.toBe(rotated.accessToken);
    expect(readTwitchTokens(dir)?.refreshToken).toBe(tokens.refreshToken);
    await expect(auth.accessToken(signal)).resolves.toBe(rotated.accessToken);
    expect(auth.identity()?.login).toBe(tokens.login);
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(rotated.accessToken);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(rotated.refreshToken);

    disk.broken = false;
    await expect(auth.accessToken(signal)).resolves.toBe(rotated.accessToken);
    expect(readTwitchTokens(dir)).toEqual(rotated);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('renueva con el par sin guardar y deja en el archivo el último', async () => {
    const third = { accessToken: 'acceso-tercero', refreshToken: 'renovacion-tercera' };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(() => Promise.resolve(granted()))
      .mockImplementationOnce(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              access_token: third.accessToken,
              refresh_token: third.refreshToken,
              expires_in: 14_400,
              scope: rotated.scopes,
              token_type: 'bearer',
            }),
          ),
        ),
      );
    const { disk, write } = flakyWrite();
    writeTwitchTokens(dir, tokens);
    const auth = createTwitchAuth({ dir, fetch, now, write });

    await expect(auth.renew(signal)).resolves.toBe(rotated.accessToken);
    await expect(auth.renew(signal)).resolves.toBe(third.accessToken);
    // La segunda renovación gasta el par que no se guardó, no el del archivo.
    expect(fetch.mock.calls[1]?.[1]?.body).toEqual(
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: rotated.refreshToken,
        client_id: tokens.clientId,
      }),
    );
    expect(readTwitchTokens(dir)).toEqual(tokens);

    disk.broken = false;
    await expect(auth.accessToken(signal)).resolves.toBe(third.accessToken);
    expect(readTwitchTokens(dir)).toEqual({ ...rotated, ...third });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('si el dueño borra el alta con un par sin guardar, deja de entregarlo', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(granted()));
    const { disk, write } = flakyWrite();
    writeTwitchTokens(dir, tokens);
    const auth = createTwitchAuth({ dir, fetch, now, write });
    await expect(auth.renew(signal)).resolves.toBe(rotated.accessToken);

    rmSync(join(dir, TWITCH_TOKENS_FILENAME));
    disk.broken = false;
    await expect(auth.accessToken(signal)).rejects.toMatchObject({ kind: 'needs-login' });
    expect(auth.identity()).toBeUndefined();
    // El archivo borrado no se vuelve a crear.
    expect(readTwitchTokens(dir)).toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('si el dueño repite el alta con un par sin guardar, manda la nueva', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(granted()));
    const { disk, write } = flakyWrite();
    writeTwitchTokens(dir, tokens);
    const auth = createTwitchAuth({ dir, fetch, now, write });
    await expect(auth.renew(signal)).resolves.toBe(rotated.accessToken);

    const redone = {
      ...tokens,
      accessToken: 'acceso-de-otra-alta',
      refreshToken: 'renovacion-de-otra-alta',
    };
    writeTwitchTokens(dir, redone);
    disk.broken = false;
    await expect(auth.accessToken(signal)).resolves.toBe(redone.accessToken);
    expect(readTwitchTokens(dir)).toEqual(redone);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('deja de esperar al abortar y conserva la renovación para los demás', async () => {
    const { fetch, respond } = pendingResponse();
    const auth = createTwitchAuth({ dir, fetch, now });
    const controller = new AbortController();
    const reason = new Error('Cancelado desde la prueba.');
    writeTwitchTokens(dir, tokens);

    const canceled = auth.renew(controller.signal);
    const remaining = auth.renew(signal);
    controller.abort(reason);
    await expect(canceled).rejects.toBe(reason);
    expect(AbortSignal.timeout).toHaveBeenCalledWith(15_000);
    const renewalSignal = fetch.mock.calls[0]?.[1]?.signal;
    expect(renewalSignal).toBeInstanceOf(AbortSignal);
    expect(renewalSignal).not.toBe(controller.signal);
    expect(renewalSignal?.aborted).toBe(false);

    respond();
    await expect(remaining).resolves.toBe(rotated.accessToken);
    expect(readTwitchTokens(dir)).toEqual(rotated);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
