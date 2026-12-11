/**
 * Tests de secrets-file — persistencia de API keys del binario.
 *
 * Cada test usa un dir temporal propio. Verifica el round-trip
 * load/save, el merge, el borrado con string vacío, el respeto a las env
 * vars ya definidas, y que solo se gestionan las MANAGED_KEYS.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FILE_ONLY_KEYS,
  loadSecretsEnv,
  MANAGED_KEYS,
  SECRET_FIELD_TO_ENV,
  saveSecretsEnv,
  SECRETS_FILENAME,
} from '../../../src/secrets/secrets-file.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shiro-secrets-'));
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.OBS_WEBSOCKET_PASSWORD;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.OBS_WEBSOCKET_PASSWORD;
});

describe('claves gestionadas', () => {
  it('MANAGED_KEYS incluye GEMINI_API_KEY y toda clave de MANAGED_KEYS tiene campo en SECRET_FIELD_TO_ENV', () => {
    expect(MANAGED_KEYS).toContain('GEMINI_API_KEY');
    expect(SECRET_FIELD_TO_ENV.gemini).toBe('GEMINI_API_KEY');
    const mapped = new Set<string>(Object.values(SECRET_FIELD_TO_ENV));
    for (const key of MANAGED_KEYS) expect(mapped.has(key)).toBe(true);
  });

  it('todo valor de SECRET_FIELD_TO_ENV está en MANAGED_KEYS (si no, saveSecretsEnv lo descartaría)', () => {
    const managed = new Set<string>(MANAGED_KEYS);
    for (const envKey of Object.values(SECRET_FIELD_TO_ENV)) expect(managed.has(envKey)).toBe(true);
  });
});

describe('saveSecretsEnv', () => {
  it('escribe el archivo y reporta cambio', () => {
    const changed = saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'sk-ant-xxx' });
    expect(changed).toBe(true);
    const content = readFileSync(join(dir, SECRETS_FILENAME), 'utf8');
    expect(content).toContain('ANTHROPIC_API_KEY=sk-ant-xxx');
    expect(content).not.toContain('ELEVENLABS_API_KEY');
  });

  it('hace merge sin pisar la otra key', () => {
    saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'a1' });
    saveSecretsEnv(dir, { ELEVENLABS_API_KEY: 'e1' });
    const content = readFileSync(join(dir, SECRETS_FILENAME), 'utf8');
    expect(content).toContain('ANTHROPIC_API_KEY=a1');
    expect(content).toContain('ELEVENLABS_API_KEY=e1');
  });

  it('un string vacío borra esa key', () => {
    saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'a1', ELEVENLABS_API_KEY: 'e1' });
    const changed = saveSecretsEnv(dir, { ANTHROPIC_API_KEY: '' });
    expect(changed).toBe(true);
    const content = readFileSync(join(dir, SECRETS_FILENAME), 'utf8');
    expect(content).not.toContain('ANTHROPIC_API_KEY');
    expect(content).toContain('ELEVENLABS_API_KEY=e1');
  });

  it('guardar el mismo valor no reporta cambio', () => {
    saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'a1' });
    const changed = saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'a1' });
    expect(changed).toBe(false);
  });

  it('un update undefined deja la key como estaba', () => {
    saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'a1' });
    const changed = saveSecretsEnv(dir, { ELEVENLABS_API_KEY: undefined });
    expect(changed).toBe(false);
    expect(readFileSync(join(dir, SECRETS_FILENAME), 'utf8')).toContain('ANTHROPIC_API_KEY=a1');
  });

  it('rechaza un valor con un salto de línea dentro y no escribe nada', () => {
    // Sin esto, el valor se serializa en dos líneas y la segunda se lee
    // después como otra clave gestionada (inyección por `secrets:save`).
    saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'a1' });
    const injected = 'g1\nANTHROPIC_API_KEY=inyectada';
    let message = '';
    try {
      saveSecretsEnv(dir, { GEMINI_API_KEY: injected });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toMatch(/salto de línea/);
    expect(message).not.toContain('inyectada');
    expect(readFileSync(join(dir, SECRETS_FILENAME), 'utf8')).toBe('ANTHROPIC_API_KEY=a1\n');
  });

  it('acepta un valor pegado con un salto de línea al final', () => {
    saveSecretsEnv(dir, { GEMINI_API_KEY: 'g1\r\n' });
    expect(readFileSync(join(dir, SECRETS_FILENAME), 'utf8')).toBe('GEMINI_API_KEY=g1\n');
  });
});

describe('GEMINI_API_KEY', () => {
  it('guarda y borra GEMINI_API_KEY en secrets.env sin tocar las otras claves', () => {
    saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'a1', GEMINI_API_KEY: 'g1' });
    const path = join(dir, SECRETS_FILENAME);
    expect(readFileSync(path, 'utf8')).toContain('GEMINI_API_KEY=g1');
    const changed = saveSecretsEnv(dir, { GEMINI_API_KEY: '' });
    expect(changed).toBe(true);
    const content = readFileSync(path, 'utf8');
    expect(content).not.toContain('GEMINI_API_KEY');
    expect(content).toContain('ANTHROPIC_API_KEY=a1');
  });

  it('carga GEMINI_API_KEY de secrets.env sin pisar una variable ya definida', () => {
    saveSecretsEnv(dir, { GEMINI_API_KEY: 'g-file' });
    expect(loadSecretsEnv(dir)).toEqual(['GEMINI_API_KEY']);
    expect(process.env.GEMINI_API_KEY).toBe('g-file');
    process.env.GEMINI_API_KEY = 'g-real';
    expect(loadSecretsEnv(dir)).toEqual([]);
    expect(process.env.GEMINI_API_KEY).toBe('g-real');
  });
});

describe('loadSecretsEnv', () => {
  it('no-op (devuelve []) si el archivo no existe', () => {
    expect(loadSecretsEnv(dir)).toEqual([]);
    expect(existsSync(join(dir, SECRETS_FILENAME))).toBe(false);
  });

  it('carga las keys en process.env y devuelve sus nombres', () => {
    saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'a1', ELEVENLABS_API_KEY: 'e1' });
    const loaded = loadSecretsEnv(dir);
    expect(loaded).toEqual(['ANTHROPIC_API_KEY', 'ELEVENLABS_API_KEY']);
    expect(process.env.ANTHROPIC_API_KEY).toBe('a1');
    expect(process.env.ELEVENLABS_API_KEY).toBe('e1');
  });

  it('NO sobrescribe una key ya definida en el entorno', () => {
    process.env.ANTHROPIC_API_KEY = 'from-real-env';
    saveSecretsEnv(dir, { ANTHROPIC_API_KEY: 'from-file' });
    const loaded = loadSecretsEnv(dir);
    expect(loaded).toEqual([]); // no cargó nada (ya estaba)
    expect(process.env.ANTHROPIC_API_KEY).toBe('from-real-env');
  });

  it('ignora líneas no gestionadas / comentarios / basura', () => {
    writeFileSync(
      join(dir, SECRETS_FILENAME),
      '# comentario\nOTHER_KEY=x\nANTHROPIC_API_KEY=a1\nbasura sin igual\n',
      'utf8',
    );
    const loaded = loadSecretsEnv(dir);
    expect(loaded).toEqual(['ANTHROPIC_API_KEY']);
    expect(process.env.ANTHROPIC_API_KEY).toBe('a1');
    expect(process.env.OTHER_KEY).toBeUndefined();
  });
});

describe('OBS_WEBSOCKET_PASSWORD — una clave que solo se escribe a mano', () => {
  const file = (): string => join(dir, SECRETS_FILENAME);

  it('el bus no puede ponerla: no es de MANAGED_KEYS ni tiene campo', () => {
    expect(FILE_ONLY_KEYS).toStrictEqual(['OBS_WEBSOCKET_PASSWORD']);
    expect(MANAGED_KEYS).not.toContain('OBS_WEBSOCKET_PASSWORD');
    expect(Object.values(SECRET_FIELD_TO_ENV)).not.toContain('OBS_WEBSOCKET_PASSWORD');
    saveSecretsEnv(dir, { OBS_WEBSOCKET_PASSWORD: 'por-el-bus' } as Record<string, string>);
    expect(existsSync(file())).toBe(false);
  });

  it('se carga del archivo, sin pisar la del entorno', () => {
    writeFileSync(file(), 'OBS_WEBSOCKET_PASSWORD=del-archivo\n', 'utf8');
    expect(loadSecretsEnv(dir)).toEqual(['OBS_WEBSOCKET_PASSWORD']);
    expect(process.env.OBS_WEBSOCKET_PASSWORD).toBe('del-archivo');

    process.env.OBS_WEBSOCKET_PASSWORD = 'del-entorno';
    expect(loadSecretsEnv(dir)).toEqual([]);
    expect(process.env.OBS_WEBSOCKET_PASSWORD).toBe('del-entorno');
  });

  it('se conserva cuando el wizard guarda otra clave', () => {
    writeFileSync(file(), 'OBS_WEBSOCKET_PASSWORD=del-archivo\n', 'utf8');
    expect(saveSecretsEnv(dir, { GEMINI_API_KEY: 'g1' })).toBe(true);
    expect(readFileSync(file(), 'utf8')).toBe(
      'GEMINI_API_KEY=g1\nOBS_WEBSOCKET_PASSWORD=del-archivo\n',
    );
    saveSecretsEnv(dir, { GEMINI_API_KEY: '' });
    expect(readFileSync(file(), 'utf8')).toBe('OBS_WEBSOCKET_PASSWORD=del-archivo\n');
  });
});
