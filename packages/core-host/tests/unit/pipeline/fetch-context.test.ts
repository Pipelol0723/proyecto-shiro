import { describe, expect, it, vi } from 'vitest';
import type { MemoryEntry } from '@proyecto-shiro/core';
import { fetchContext } from '../../../src/pipeline/conversation-flow.js';
import { makeFakeMemory, makeLogger } from '../../helpers/pipeline-fakes.js';

const config = { recentLimit: 5, semanticLimit: 3, timeoutMs: 1_000 };

describe('fetchContext', () => {
  it('devuelve los recientes sin excluir entradas ni buscar por similitud si nadie ha escrito', async () => {
    const searchSemantic = vi.fn().mockResolvedValue([]);
    const memory = { ...makeFakeMemory(), searchSemantic };
    const entry: MemoryEntry = {
      id: 'r1',
      userId: 'me',
      role: 'user',
      text: 'Hola',
      timestamp: '2026-12-05T12:00:00.000Z',
    };
    await memory.save(entry);
    const getRecent = vi.spyOn(memory, 'getRecent');

    const result = await fetchContext(memory, undefined, 'me', undefined, config, makeLogger());

    expect(searchSemantic).not.toHaveBeenCalled();
    expect(getRecent).toHaveBeenCalledOnce();
    expect(getRecent).toHaveBeenCalledWith('me', 5, undefined);
    expect(result).toEqual({
      memoryContext: 'Conversación reciente:\n- Usuario: Hola',
      recent: [entry],
      lastOwnerMessageAt: new Date(entry.timestamp),
      hasPublic: false,
    });
  });

  it('devuelve una lista vacía cuando la memoria no aporta entradas', async () => {
    const result = await fetchContext(
      makeFakeMemory(),
      undefined,
      'me',
      undefined,
      config,
      makeLogger(),
    );

    expect(result).toEqual({ memoryContext: '', recent: [], hasPublic: false });
  });

  describe('con dos almacenes (ADR 0037 §6)', () => {
    const make = (
      id: string,
      scope: 'private' | 'public',
      role: MemoryEntry['role'] = 'user',
    ): MemoryEntry => ({
      id,
      userId: 'me',
      role,
      text: `texto ${id}`,
      timestamp: '2026-12-08T12:00:00.000Z',
      scope,
    });

    it('en un turno privado, lo del almacén público va rotulado y con su propio límite', async () => {
      const memory = {
        scope: 'private' as const,
        publicSemanticLimit: 1,
        save: () => Promise.resolve(),
        getRecent: () =>
          Promise.resolve([make('r1', 'private'), make('r2', 'public', 'assistant')]),
        searchSemantic: () =>
          Promise.resolve([
            make('s1', 'private'),
            make('s2', 'private'),
            make('s3', 'private'),
            make('s4', 'private'),
            make('r2', 'public', 'assistant'),
            make('t1', 'public'),
            make('t2', 'public'),
          ]),
      };

      const result = await fetchContext(memory, 'hola', 'me', 'actual', config, makeLogger());

      expect(result.hasPublic).toBe(true);
      expect(result.memoryContext).toBe(
        [
          'Conversación reciente:',
          '- Usuario: texto r1',
          '- Shiro (en público): texto r2',
          '',
          'Otros momentos relevantes de la conversación:',
          '- Usuario: texto s1',
          '- Usuario: texto s2',
          '- Usuario: texto s3',
          '- Usuario (en público): texto t1',
          '',
          'Lo marcado «en público» se dijo con gente delante, por ejemplo en un directo.',
        ].join('\n'),
      );
    });

    it('en un turno público nada lleva rótulo y lo parecido usa el límite de siempre', async () => {
      const memory = {
        scope: 'public' as const,
        publicSemanticLimit: 0,
        save: () => Promise.resolve(),
        getRecent: () => Promise.resolve([make('r1', 'public')]),
        searchSemantic: () =>
          Promise.resolve([
            make('t1', 'public'),
            make('t2', 'public'),
            make('t3', 'public'),
            make('t4', 'public'),
          ]),
      };

      const result = await fetchContext(memory, 'hola', 'me', 'actual', config, makeLogger());

      expect(result.hasPublic).toBe(false);
      expect(result.memoryContext).toBe(
        [
          'Conversación reciente:',
          '- Usuario: texto r1',
          '',
          'Otros momentos relevantes de la conversación:',
          '- Usuario: texto t1',
          '- Usuario: texto t2',
          '- Usuario: texto t3',
        ].join('\n'),
      );
    });
  });
});
