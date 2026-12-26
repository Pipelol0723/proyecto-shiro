/**
 * Los colores de la app salen de la paleta del personaje (RD-1): los tokens
 * canónicos de `shiro.css` valen lo que dice
 * `docs/design/shiro-design-master/palette.json`, y ninguna hoja de estilos
 * fuera del tema escribe un color a mano.
 */

import { relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SRC, THEME_FILE, cssFiles, palette, readCss, token } from './tokens';

/** Token del tema → nombre del color en palette.json. */
const CANON: Record<string, string> = {
  '--bg': 'background',
  '--uniform': 'uniform',
  '--field': 'uniformShade',
  '--hair': 'hair',
  '--hair-light': 'hairLight',
  '--hair-shade': 'hairShade',
  '--glow': 'glow',
  '--halo': 'glowHalo',
  '--sand': 'skinShade',
  '--blush': 'blush',
};

/**
 * Un color escrito a mano: hexadecimal, función de color (no `color-mix`, que
 * mezcla variables) o un nombre de color como valor de una propiedad.
 */
const HAND_COLOR =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|:[^;{}]*\b(?:white|black|red|green|blue|gray|grey|orange|yellow|pink|purple|silver)\b(?![-\w(])/i;

describe('paleta del tema', () => {
  it.each(Object.entries(CANON))('%s es el color «%s» de palette.json', (name, color) => {
    expect(palette()[color], `palette.json no tiene ${color}`).toBeDefined();
    expect(token(name)).toBe(palette()[color]);
  });

  it('ninguna hoja de estilos fuera del tema escribe un color a mano', () => {
    const files = cssFiles().filter((file) => file !== THEME_FILE);
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.flatMap((file) =>
      readCss(file)
        .split('\n')
        .map((line, i) => ({ line, where: `${relative(SRC, file)}:${String(i + 1)}` }))
        .filter(({ line }) => HAND_COLOR.test(line))
        .map(({ where }) => where),
    );
    expect(offenders).toEqual([]);
  });

  it('reconoce un color a mano y deja pasar lo que no lo es', () => {
    for (const line of [
      'color: #fff;',
      'background: rgba(0, 0, 0, 0.4);',
      'border: 1px solid white;',
      'color: oklch(70% 0.1 200);',
      'box-shadow: 0 0 0 1px BLACK;',
    ]) {
      expect(HAND_COLOR.test(line), line).toBe(true);
    }
    for (const line of [
      'white-space: nowrap;',
      'color: var(--accent);',
      'background: color-mix(in srgb, var(--ok) 14%, transparent);',
      'transition: color 160ms var(--ease-out);',
      'grid-template-columns: 1fr;',
    ]) {
      expect(HAND_COLOR.test(line), line).toBe(false);
    }
  });
});
