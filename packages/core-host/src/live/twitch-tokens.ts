/**
 * Guarda los permisos de Twitch junto a la configuración del servidor.
 * El renombrado deja un par completo disponible aunque se interrumpa la escritura.
 */

import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

export const TWITCH_TOKENS_FILENAME = 'twitch-tokens.json';

const MAX_FILE_BYTES = 64 * 1024;

export interface TwitchTokens {
  /** La aplicación de Twitch con la que se hizo el alta. */
  clientId: string;
  accessToken: string;
  refreshToken: string;
  /** Cuándo caduca el permiso de acceso, en milisegundos de época. */
  expiresAt: number;
  scopes: string[];
  /** La cuenta que dio el permiso: la de Shiro. */
  userId: string;
  login: string;
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && value.trim() !== '';
}

function isScopeList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 64 && value.every(isText);
}

function parseTokens(value: unknown): TwitchTokens | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { clientId, accessToken, refreshToken, expiresAt, scopes, userId, login } = value as Record<
    string,
    unknown
  >;
  if (
    !isText(clientId) ||
    !isText(accessToken) ||
    !isText(refreshToken) ||
    typeof expiresAt !== 'number' ||
    !Number.isFinite(expiresAt) ||
    !isScopeList(scopes) ||
    !isText(userId) ||
    !isText(login)
  ) {
    return undefined;
  }
  return { clientId, accessToken, refreshToken, expiresAt, scopes, userId, login };
}

/**
 * Si hay algo con el nombre del archivo, se pueda leer o no. Solo dice que no
 * cuando el sistema confirma que no existe: ante cualquier otro fallo (una
 * carpeta que no se deja ver un momento) da por que sigue ahí.
 */
export function hasTwitchTokensFile(dir: string): boolean {
  try {
    lstatSync(join(dir, TWITCH_TOKENS_FILENAME));
    return true;
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

/** Lee el archivo si existe, se puede leer y contiene un par válido. */
export function readTwitchTokens(dir: string): TwitchTokens | undefined {
  try {
    const fd = openSync(join(dir, TWITCH_TOKENS_FILENAME), 'r');
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;

      // El byte extra detecta si el archivo creció después de medirlo.
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const bytesRead = readSync(fd, buffer, length, buffer.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > MAX_FILE_BYTES) return undefined;
      const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
      return parseTokens(JSON.parse(content));
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/** Escribe el par entero en un temporal de la misma carpeta y lo renombra. */
export function writeTwitchTokens(dir: string, tokens: TwitchTokens): void {
  let temporaryPath: string | undefined;
  try {
    const value = parseTokens(tokens);
    if (value === undefined) throw new Error('Los permisos de Twitch tienen un formato inválido.');
    const content = `${JSON.stringify(value, null, 2)}\n`;
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) {
      throw new Error('El archivo de permisos de Twitch supera el tamaño permitido.');
    }

    mkdirSync(dir, { recursive: true });
    const path = join(dir, TWITCH_TOKENS_FILENAME);
    const candidate = `${path}.${randomUUID()}.tmp`;
    // El modo solo cuenta fuera de Windows: allí el archivo hereda los
    // permisos de su carpeta.
    const fd = openSync(candidate, 'wx', 0o600);
    temporaryPath = candidate;
    try {
      writeFileSync(fd, content, 'utf8');
      // Al disco antes de cambiarle el nombre: un corte de luz no deja el
      // archivo vacío.
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporaryPath, path);
  } catch {
    if (temporaryPath !== undefined) {
      try {
        unlinkSync(temporaryPath);
      } catch {
        // Se conserva el mismo mensaje aunque el sistema impida borrar el temporal.
      }
    }
    throw new Error('No se pudo guardar el archivo de permisos de Twitch.');
  }
}
