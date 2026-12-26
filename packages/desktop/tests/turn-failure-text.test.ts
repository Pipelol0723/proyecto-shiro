/** Qué se dice de cada fallo de un modelo: la causa y, si se puede, qué hacer. */

import { describe, expect, it } from 'vitest';
import { TURN_FAILURE_REASONS } from '@proyecto-shiro/core';
import { describeTurnFailure } from '../src/state/turn-failure-text';

describe('describeTurnFailure', () => {
  it('tiene un texto propio para cada motivo y cada modelo', () => {
    const texts = (['cloud', 'local'] as const).flatMap((tier) =>
      TURN_FAILURE_REASONS.map((reason) => describeTurnFailure({ reason, tier })),
    );
    expect(texts.every((text) => text.length > 0)).toBe(true);
  });

  it('en la nube, cada motivo tiene su propio texto', () => {
    const texts = TURN_FAILURE_REASONS.map((reason) =>
      describeTurnFailure({ reason, tier: 'cloud' }),
    );
    expect(new Set(texts).size).toBe(TURN_FAILURE_REASONS.length);
  });

  it('un fallo local sin motivo conocido no culpa al modelo: pudo ser otro paso', () => {
    const text = describeTurnFailure({ reason: 'unknown', tier: 'local' });
    expect(text).not.toMatch(/modelo local/);
    expect(text).toMatch(/no pude/);
  });

  it('es solo la causa: con qué modelo sigue lo dice la fila, según cómo vaya', () => {
    for (const reason of TURN_FAILURE_REASONS) {
      expect(describeTurnFailure({ reason, tier: 'cloud' })).not.toMatch(/modelo local/);
    }
  });

  it('un tiempo agotado no dice que Ollama esté cerrado: dice que tarda y que se reintente', () => {
    const local = describeTurnFailure({ reason: 'timeout', tier: 'local' });
    expect(local).toMatch(/Ollama tardó/);
    expect(local).toMatch(/cargando el modelo/);
    expect(local).toMatch(/vuelve a intentarlo/);
    expect(local).not.toMatch(/Comprueba que está abierto/);
    expect(describeTurnFailure({ reason: 'timeout', tier: 'cloud' })).toMatch(/tardó/);
  });

  it('nombra la causa: la clave, el límite, Ollama o el modelo que falta', () => {
    expect(describeTurnFailure({ reason: 'auth', tier: 'cloud' })).toMatch(/clave/);
    expect(describeTurnFailure({ reason: 'missing-key', tier: 'cloud' })).toMatch(/clave/);
    expect(describeTurnFailure({ reason: 'quota', tier: 'cloud' })).toMatch(/límite|saldo/);
    expect(describeTurnFailure({ reason: 'unavailable', tier: 'local' })).toMatch(/Ollama/);
    expect(describeTurnFailure({ reason: 'model-missing', tier: 'local' })).toMatch(/ollama pull/);
  });
});

// IN-F: el motivo nuevo dice lo que pasó, no el aviso genérico.
describe('describeTurnFailure — respuesta vacía', () => {
  it('la nube y el local tienen su propio texto, distinto del genérico', () => {
    const cloud = describeTurnFailure({ reason: 'empty', tier: 'cloud' });
    const local = describeTurnFailure({ reason: 'empty', tier: 'local' });

    expect(cloud).toMatch(/sin texto/);
    expect(local).toMatch(/sin texto/);
    expect(cloud).not.toBe(describeTurnFailure({ reason: 'unknown', tier: 'cloud' }));
    expect(local).not.toBe(describeTurnFailure({ reason: 'unknown', tier: 'local' }));
  });
});
