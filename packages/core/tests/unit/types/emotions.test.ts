import { describe, expect, it } from 'vitest';
import { EMOTIONS, isEmotion } from '../../../src/types/emotions.js';

describe('emociones', () => {
  it('son las nueve de la biblia del personaje, con las cinco de siempre primero', () => {
    expect(EMOTIONS).toEqual([
      'neutral',
      'divertida',
      'pensativa',
      'molesta',
      'vulnerable',
      'sorprendida',
      'feliz',
      'avergonzada',
      'somnolienta',
    ]);
  });

  it('isEmotion acepta las nuevas', () => {
    for (const emotion of ['sorprendida', 'feliz', 'avergonzada', 'somnolienta']) {
      expect(isEmotion(emotion), emotion).toBe(true);
    }
  });

  it('las caras que no son emociones no entran: dormida y bostezo las pide el avatar', () => {
    for (const value of ['asleep', 'yawn', 'surprise', 'alegre', '', undefined, 3]) {
      expect(isEmotion(value), String(value)).toBe(false);
    }
  });
});
