/**
 * Cada tema da un color a cada emoción: el orbe lo pinta con
 * `var(--<emoción>-color)`, y una variable que falta deja el orbe sin color.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EMOTIONS } from '@proyecto-shiro/core';

const THEMES_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../src/themes');

describe('colores de emoción por tema', () => {
  it.each(['kawaii.css', 'cyber.css', 'editorial.css'])('%s define las nueve', (file) => {
    const css = readFileSync(join(THEMES_DIR, file), 'utf8');
    expect(EMOTIONS).toHaveLength(9);
    for (const emotion of EMOTIONS) {
      expect(css, `${file} no define --${emotion}-color`).toMatch(
        new RegExp(`--${emotion}-color:\\s*#[0-9a-fA-F]{6};`),
      );
    }
  });
});
