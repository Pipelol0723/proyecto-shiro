import { describe, expect, it } from 'vitest';
import {
  PublicMemoryConfigError,
  assertSeparateStores,
  derivePublicDbPath,
  parsePublicMemoryConfig,
  publicMemoryManagerConfig,
} from '../../../../src/node.js';

describe('parsePublicMemoryConfig', () => {
  it('aplica los valores por defecto si falta el bloque', () => {
    expect(parsePublicMemoryConfig({ letta: {} })).toStrictEqual({
      agent_id: '',
      agent_name: 'shiro-memory-public',
      modes: ['streaming'],
      semantic_limit: 2,
    });
  });

  it('vale igual sin configuración de memoria', () => {
    expect(parsePublicMemoryConfig(undefined).modes).toStrictEqual(['streaming']);
  });

  it('acepta los ajustes de un bloque completo', () => {
    const settings = {
      db_path: './data/publica.db',
      agent_id: 'agent-publico',
      agent_name: 'shiro-publica',
      modes: ['gaming', 'streaming'],
      semantic_limit: 0,
    };
    expect(parsePublicMemoryConfig({ public: settings })).toStrictEqual(settings);
  });

  it('acepta que ningún modo sea público', () => {
    expect(parsePublicMemoryConfig({ public: { modes: [] } }).modes).toStrictEqual([]);
  });

  it.each([
    [{ mode: ['streaming'] }, 'mode'],
    [{ modes: ['none'] }, 'modes.0'],
    [{ modes: 'streaming' }, 'modes'],
    [{ db_path: '' }, 'db_path'],
    [{ agent_name: '' }, 'agent_name'],
    [{ semantic_limit: -1 }, 'semantic_limit'],
    [{ semantic_limit: 1.5 }, 'semantic_limit'],
    [null, '<raíz>'],
  ])('rechaza %j e indica la ruta %s', (settings, path) => {
    const parse = () => parsePublicMemoryConfig({ public: settings });
    expect(parse).toThrow(PublicMemoryConfigError);
    expect(parse).toThrow(`config memory.public inválida — ${path}:`);
  });
});

describe('derivePublicDbPath', () => {
  it.each([
    ['./data/memory.db', './data/memory-public.db'],
    ['C:\\datos\\memory.db', 'C:\\datos\\memory-public.db'],
    ['./data.d/memory', './data.d/memory-public'],
    [':memory:', ':memory:'],
  ])('de %s saca %s', (privatePath, publicPath) => {
    expect(derivePublicDbPath(privatePath)).toBe(publicPath);
  });
});

describe('publicMemoryManagerConfig', () => {
  const raw = {
    user_id: 'pipe',
    letta: { base_url: 'http://localhost:8283', agent_id: 'agent-privado', timeout_ms: 500 },
    local: { db_path: './data/memory.db' },
    pipeline: { recent_limit: 10 },
    public: { modes: ['streaming'] },
  };

  it('copia la configuración privada y cambia solo el archivo y el agente', () => {
    const settings = parsePublicMemoryConfig(raw);
    expect(publicMemoryManagerConfig(raw, settings, './data/memory.db')).toStrictEqual({
      user_id: 'pipe',
      letta: {
        base_url: 'http://localhost:8283',
        agent_id: '',
        agent_name: 'shiro-memory-public',
        timeout_ms: 500,
      },
      local: { db_path: './data/memory-public.db' },
      pipeline: { recent_limit: 10 },
    });
  });

  it('respeta el archivo y el agente que se indiquen', () => {
    const settings = parsePublicMemoryConfig({
      public: { db_path: './otra/publica.db', agent_id: 'agent-publico' },
    });
    const config = publicMemoryManagerConfig(raw, settings, './data/memory.db');
    expect(config.local).toStrictEqual({ db_path: './otra/publica.db' });
    expect(config.letta).toMatchObject({ agent_id: 'agent-publico' });
  });

  it('con la memoria privada en RAM, la pública también lo está', () => {
    const settings = parsePublicMemoryConfig(undefined);
    const config = publicMemoryManagerConfig(undefined, settings, ':memory:');
    expect(config.local).toStrictEqual({ db_path: ':memory:' });
  });

  it('no toca la configuración que recibe', () => {
    const copy = structuredClone(raw);
    publicMemoryManagerConfig(raw, parsePublicMemoryConfig(raw), './data/memory.db');
    expect(raw).toStrictEqual(copy);
  });
});

describe('assertSeparateStores', () => {
  const privateStore = { dbPath: './data/memory.db', agentId: 'agent-privado' };

  it('acepta dos archivos y dos agentes distintos', () => {
    const publicStore = { dbPath: './data/memory-public.db', agentId: 'agent-publico' };
    expect(() => assertSeparateStores(privateStore, publicStore)).not.toThrow();
  });

  it('acepta que todavía no haya agentes', () => {
    expect(() =>
      assertSeparateStores(
        { dbPath: './data/memory.db', agentId: undefined },
        { dbPath: './data/memory-public.db', agentId: undefined },
      ),
    ).not.toThrow();
  });

  it('acepta dos memorias en RAM: cada una es la suya', () => {
    expect(() =>
      assertSeparateStores(
        { dbPath: ':memory:', agentId: undefined },
        { dbPath: ':memory:', agentId: undefined },
      ),
    ).not.toThrow();
  });

  it('rechaza el mismo archivo escrito de dos formas', () => {
    const check = () =>
      assertSeparateStores(privateStore, { dbPath: 'data/./memory.db', agentId: 'agent-publico' });
    expect(check).toThrow(PublicMemoryConfigError);
    expect(check).toThrow('mismo archivo');
  });

  it('en Windows no distingue mayúsculas en la ruta', () => {
    const publicStore = { dbPath: './DATA/Memory.db', agentId: 'agent-publico' };
    expect(() => assertSeparateStores(privateStore, publicStore, 'win32')).toThrow('mismo archivo');
    expect(() => assertSeparateStores(privateStore, publicStore, 'linux')).not.toThrow();
  });

  it('rechaza el mismo agente de Letta', () => {
    const check = () =>
      assertSeparateStores(privateStore, {
        dbPath: './data/memory-public.db',
        agentId: 'agent-privado',
      });
    expect(check).toThrow(PublicMemoryConfigError);
    expect(check).toThrow('mismo agente');
  });
});
