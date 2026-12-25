/**
 * Contraste del tema «Shiro» (P-08, R-286 y la regla de accesibilidad del
 * rediseño: texto a 5:1 o más sobre los paneles). Lee los tokens de
 * `shiro.css` y calcula el contraste WCAG 2.x. Además, ninguna hoja puede
 * poner otro color de texto sobre un fondo de acento: el acento es blanco.
 */

import { relative } from 'node:path';
import { describe, it, expect } from 'vitest';
import { SRC, blend, contrast, cssFiles, readCss, token } from './tokens';

const SURFACES = ['--bg', '--panel', '--uniform', '--field'];

describe('contraste del tema', () => {
  it.each(['--accent', '--accent-hover'])('--on-accent sobre %s ≥ 4,5:1', (name) => {
    const accent = token(name);
    const onAccent = token('--on-accent');
    expect(accent, `shiro.css no define ${name}`).not.toBeNull();
    expect(onAccent).not.toBeNull();
    expect(contrast(accent!, onAccent!)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['--ink', '--ink-mute', '--ink-faint', '--ok', '--warn', '--error'])(
    '%s ≥ 5:1 sobre el fondo, el panel, el uniforme y los campos',
    (name) => {
      const color = token(name);
      expect(color, `shiro.css no define ${name}`).not.toBeNull();
      for (const surface of SURFACES) {
        const back = token(surface);
        expect(back, `shiro.css no define ${surface}`).not.toBeNull();
        expect(contrast(color!, back!), `${name} sobre ${surface}`).toBeGreaterThanOrEqual(5);
      }
    },
  );

  // Las etiquetas de estado de Setup: el texto sobre su propio color al 14 %.
  it.each(['--ok', '--error'])('%s ≥ 5:1 sobre su fondo teñido al 14 %%', (name) => {
    const color = token(name)!;
    for (const surface of ['--panel', '--uniform']) {
      const back = blend(color, token(surface)!, 0.14);
      expect(contrast(color, back), `${name} sobre ${surface} teñido`).toBeGreaterThanOrEqual(5);
    }
  });

  it('toda regla con fondo de acento lleva el texto en --on-accent', () => {
    const rules = cssFiles().flatMap((file) =>
      (readCss(file).match(/[^{}]+\{[^{}]*\}/g) ?? [])
        .filter((rule) => /background(-color)?:\s*var\(--accent(-hover)?\)/.test(rule))
        .map((rule) => ({ rule, file: relative(SRC, file) })),
    );
    // Enviar, grabar, guardar una clave, permitir una herramienta y actualizar.
    expect(rules.length).toBeGreaterThanOrEqual(5);
    const bad = rules
      .filter(({ rule }) => !/(^|[\s;{])color:\s*var\(--on-accent\)/.test(rule))
      .map(({ rule, file }) => `${file}: ${rule.trim().split('{')[0]!.trim()}`);
    expect(bad).toEqual([]);
  });
});
