/**
 * El tema da un color a cada emoción: el orbe lo pinta con
 * `var(--<emoción>-color)`, y una variable que falta deja el orbe sin color.
 * En el tema «Shiro» el orbe es blanco para todas: la emoción será intensidad
 * y pulso, no color (RD-3).
 */

import { describe, expect, it } from 'vitest';
import { EMOTIONS } from '@proyecto-shiro/core';
import { palette, token } from './tokens';

describe('colores de emoción del tema', () => {
  it('define las nueve, todas con el blanco firma', () => {
    expect(EMOTIONS).toHaveLength(9);
    for (const emotion of EMOTIONS) {
      expect(token(`--${emotion}-color`), `shiro.css no define --${emotion}-color`).toBe(
        palette().glow,
      );
    }
  });
});
