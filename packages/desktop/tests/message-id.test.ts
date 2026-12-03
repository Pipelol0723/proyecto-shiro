/**
 * Id de los mensajes que envía el cliente: no puede depender de
 * `crypto.randomUUID`, que solo existe en un contexto seguro.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { newMessageId } from '../src/state/message-id';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('newMessageId', () => {
  it('usa crypto.randomUUID cuando existe', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'uuid-de-prueba' });

    expect(newMessageId()).toBe('uuid-de-prueba');
  });

  it('sin randomUUID (HTTP desde otra máquina) da ids propios, distintos y cortos', () => {
    vi.stubGlobal('crypto', {});

    const ids = new Set(Array.from({ length: 50 }, () => newMessageId()));

    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id.length).toBeGreaterThan(0);
      // El servidor no devuelve un `messageId` de más de 128 caracteres.
      expect(id.length).toBeLessThanOrEqual(128);
    }
  });
});
