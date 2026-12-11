/**
 * Comprueba que el archivo de Twitch conserva un par completo y descarta archivos inválidos.
 * Usa una carpeta temporal por prueba para ejercitar también el renombrado real.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  hasTwitchTokensFile,
  readTwitchTokens,
  TWITCH_TOKENS_FILENAME,
  writeTwitchTokens,
} from '../../../src/live/twitch-tokens.js';
import type { TwitchTokens } from '../../../src/live/twitch-tokens.js';

const tokens: TwitchTokens = {
  clientId: 'app-de-prueba',
  accessToken: 'acceso-de-prueba',
  refreshToken: 'renovacion-de-prueba',
  expiresAt: 1_800_000_000_000,
  scopes: ['user:read:chat'],
  userId: '1234',
  login: 'shiro_prueba',
};

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shiro-twitch-tokens-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function put(content: string): void {
  writeFileSync(join(dir, TWITCH_TOKENS_FILENAME), content, 'utf8');
}

describe('archivo de permisos de Twitch', () => {
  it('crea la carpeta, guarda el par y lo reemplaza sin dejar temporales', () => {
    const nested = join(dir, 'servidor');
    writeTwitchTokens(nested, tokens);
    expect(readTwitchTokens(nested)).toEqual(tokens);

    const updated = { ...tokens, accessToken: 'acceso-nuevo', refreshToken: 'renovacion-nueva' };
    writeTwitchTokens(nested, updated);
    expect(readTwitchTokens(nested)).toEqual(updated);
    expect(readdirSync(nested)).toEqual([TWITCH_TOKENS_FILENAME]);
  });

  it('dice si el archivo está, se pueda leer o no', () => {
    expect(hasTwitchTokensFile(dir)).toBe(false);
    put('{');
    expect(readTwitchTokens(dir)).toBeUndefined();
    expect(hasTwitchTokensFile(dir)).toBe(true);
  });

  it('si el sistema no sabe decir si está, da por que sigue ahí', () => {
    // Una ruta que el sistema rechaza sin llegar a mirar: no es un «no existe».
    const odd = `${dir}\0`;
    expect(readTwitchTokens(odd)).toBeUndefined();
    expect(hasTwitchTokensFile(odd)).toBe(true);
  });

  it('devuelve undefined si falta el archivo', () => {
    expect(readTwitchTokens(dir)).toBeUndefined();
  });

  it('devuelve undefined si el JSON está roto', () => {
    put('{');
    expect(readTwitchTokens(dir)).toBeUndefined();
  });

  it.each([
    { clientId: undefined },
    { expiresAt: '1800000000000' },
    { login: '' },
    { userId: 'x'.repeat(4097) },
    { scopes: [123] },
    { scopes: Array<string>(65).fill('user:read:chat') },
  ])('descarta un archivo con campos inválidos', (patch) => {
    put(JSON.stringify({ ...tokens, ...patch }));
    expect(readTwitchTokens(dir)).toBeUndefined();
  });

  it('ignora los campos sobrantes', () => {
    put(JSON.stringify({ ...tokens, extra: true }));
    expect(readTwitchTokens(dir)).toEqual(tokens);
  });

  it('rechaza un JSON válido que supera los 64 KiB', () => {
    put(JSON.stringify({ ...tokens, extra: 'á'.repeat(32 * 1024) }));
    expect(readTwitchTokens(dir)).toBeUndefined();
  });

  it('borra el temporal si no puede renombrarlo y da un mensaje fijo', () => {
    mkdirSync(join(dir, TWITCH_TOKENS_FILENAME));
    expect(() => writeTwitchTokens(dir, tokens)).toThrow(
      /^No se pudo guardar el archivo de permisos de Twitch\.$/,
    );
    expect(readdirSync(dir)).toEqual([TWITCH_TOKENS_FILENAME]);
  });
});
