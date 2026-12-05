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

    expect(result).toEqual({ memoryContext: '', recent: [] });
  });
});
