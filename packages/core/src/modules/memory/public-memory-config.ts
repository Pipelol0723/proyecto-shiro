/**
 * Ajustes del almacén público de la memoria (ADR 0037 §6).
 *
 * El almacén público es otro gestor de memoria con la misma configuración
 * que el privado, salvo su archivo SQLite y su agente de Letta. Sus ajustes
 * van en `modules.memory.config.public`, y todos tienen valor por defecto.
 */

import { extname, resolve } from 'node:path';
import { z } from 'zod';

export const PublicMemorySettingsSchema = z.strictObject({
  /**
   * Archivo SQLite del almacén público. Si falta, es el del privado con
   * `-public` antes de la extensión.
   */
  db_path: z.string().min(1).optional(),
  /** Agente de Letta del almacén público. Vacío: se crea solo y se guarda en su archivo. */
  agent_id: z.string().default(''),
  /** Nombre con el que se crea ese agente. */
  agent_name: z.string().min(1).default('shiro-memory-public'),
  /** Modos de actividad del dueño que hacen público un turno. */
  modes: z.array(z.enum(['gaming', 'streaming'])).default(['streaming']),
  /** Cuántos recuerdos parecidos del almacén público entran en un turno privado. */
  semantic_limit: z.number().int().nonnegative().default(2),
});

export type PublicMemorySettings = z.infer<typeof PublicMemorySettingsSchema>;

export class PublicMemoryConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublicMemoryConfigError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Valida el bloque `public` de la configuración de la memoria y aplica los
 * valores por defecto. Recibe la configuración entera del módulo de memoria.
 */
export function parsePublicMemoryConfig(rawMemoryConfig: unknown): PublicMemorySettings {
  const raw = isRecord(rawMemoryConfig) ? rawMemoryConfig.public : undefined;
  const parsed = PublicMemorySettingsSchema.safeParse(raw === undefined ? {} : raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.flatMap((issue) => {
      if (issue.code === 'unrecognized_keys') {
        return issue.keys.map((key) => `${[...issue.path, key].join('.')}: ${issue.message}`);
      }
      return `${issue.path.join('.') || '<raíz>'}: ${issue.message}`;
    });
    throw new PublicMemoryConfigError(`config memory.public inválida — ${problems.join('; ')}`);
  }
  return parsed.data;
}

/** El archivo del almacén público que corresponde al del privado. */
export function derivePublicDbPath(privateDbPath: string): string {
  if (privateDbPath === ':memory:') return privateDbPath;
  const extension = extname(privateDbPath);
  const stem = extension === '' ? privateDbPath : privateDbPath.slice(0, -extension.length);
  return `${stem}-public${extension}`;
}

/**
 * La configuración del gestor del almacén público: la del privado, con otro
 * archivo y otro agente. No modifica la que recibe.
 */
export function publicMemoryManagerConfig(
  rawMemoryConfig: unknown,
  settings: PublicMemorySettings,
  privateDbPath: string,
): Record<string, unknown> {
  const base = isRecord(rawMemoryConfig) ? rawMemoryConfig : {};
  const shared = Object.fromEntries(Object.entries(base).filter(([key]) => key !== 'public'));
  return {
    ...shared,
    letta: {
      ...(isRecord(base.letta) ? base.letta : {}),
      agent_id: settings.agent_id,
      agent_name: settings.agent_name,
    },
    local: {
      ...(isRecord(base.local) ? base.local : {}),
      db_path: settings.db_path ?? derivePublicDbPath(privateDbPath),
    },
  };
}

/** Lo que identifica a un almacén: su archivo y, si ya lo tiene, su agente de Letta. */
export interface MemoryStoreIdentity {
  dbPath: string;
  agentId: string | undefined;
}

function sameFile(a: string, b: string, platform: NodeJS.Platform): boolean {
  // Cada `:memory:` es una base distinta, aunque el nombre sea el mismo.
  if (a === ':memory:' || b === ':memory:') return false;
  const caseSensitive = platform !== 'win32' && platform !== 'darwin';
  const normalize = (path: string): string => {
    const absolute = resolve(path);
    return caseSensitive ? absolute : absolute.toLowerCase();
  };
  return normalize(a) === normalize(b);
}

/**
 * Lanza si los dos almacenes comparten archivo o agente de Letta: el servidor
 * no arranca así (ADR 0037 §6). Un almacén sin agente todavía no choca con
 * nadie: el suyo se crea aparte.
 */
export function assertSeparateStores(
  privateStore: MemoryStoreIdentity,
  publicStore: MemoryStoreIdentity,
  platform: NodeJS.Platform = process.platform,
): void {
  if (sameFile(privateStore.dbPath, publicStore.dbPath, platform)) {
    throw new PublicMemoryConfigError(
      `la memoria privada y la pública apuntan al mismo archivo (${publicStore.dbPath}): ` +
        'cada una necesita el suyo',
    );
  }
  if (privateStore.agentId !== undefined && privateStore.agentId === publicStore.agentId) {
    throw new PublicMemoryConfigError(
      `la memoria privada y la pública apuntan al mismo agente de Letta (${publicStore.agentId}): ` +
        'cada una necesita el suyo',
    );
  }
}
