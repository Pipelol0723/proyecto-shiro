/**
 * La forma del tema: radios de 2, 4 y 6 px y nada redondo salvo el orbe; el
 * foco de teclado a la vista y, con «reducir movimiento», ni animaciones ni
 * transiciones.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SRC, cssFiles, readCss } from './tokens';

const BASE = readCss(resolve(SRC, 'themes/base.css'));
const MARKS = readCss(resolve(SRC, 'components/Marks/Marks.module.css'));
const ORB = resolve(SRC, 'components/Orb/Orb.module.css');
const DOCK = resolve(SRC, 'screens/Conversation/ConversationScreen.module.css');

/** Un radio, en cualquiera de sus formas: el atajo o una sola esquina. */
const RADIUS = /border-(?:[a-z]+-)*radius\s*:/;
const TOKEN_RADIUS = /^border-(?:[a-z]+-)*radius: var\(--radius-(?:mark|sm|md)\);$/;
/** Un contorno quitado: `none`, `0` o transparente, también por partes. */
const NO_OUTLINE =
  /outline(?:-style|-width|-color)?\s*:\s*(?:[^;]*\s)?(?:none|0|transparent)\s*(?:!important\s*)?;/;
/** La única regla que puede quitar un contorno: la del campo de la conversación. */
const INPUT_RULE = /\.input:focus \{\s*outline: none;\s*\}/;

/** Los componentes de la app, con ruta absoluta. */
function tsxFiles(dir: string = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return entry.name.endsWith('.tsx') ? [path] : [];
  });
}

/** Una hoja sin la regla del campo, con los saltos de línea en su sitio. */
function cssWithoutInputRule(file: string): string {
  const css = readCss(file);
  return file === DOCK ? css.replace(INPUT_RULE, (rule) => rule.replace(/[^\n]/g, ' ')) : css;
}

/** Dónde está cada línea que cumple `pattern` y no pasa por `allowed`. */
function offenders(
  files: string[],
  read: (file: string) => string,
  pattern: RegExp,
  allowed: (file: string, line: string) => boolean = () => false,
): string[] {
  return files.flatMap((file) =>
    read(file)
      .split('\n')
      .map((line, i) => ({ line: line.trim(), at: `${relative(SRC, file)}:${String(i + 1)}` }))
      .filter(({ line }) => pattern.test(line) && !allowed(file, line))
      .map(({ at }) => at),
  );
}

describe('forma del tema', () => {
  it.each([
    ['--radius-mark', '2px'],
    ['--radius-sm', '4px'],
    ['--radius-md', '6px'],
  ])('%s vale %s', (name, value) => {
    expect(BASE).toContain(`${name}: ${value};`);
  });

  it('ninguna hoja escribe un radio a mano: solo los tres del tema y el círculo del orbe', () => {
    const found = offenders(
      cssFiles(),
      readCss,
      RADIUS,
      (file, line) => TOKEN_RADIUS.test(line) || (file === ORB && line === 'border-radius: 50%;'),
    );
    expect(found).toStrictEqual([]);
  });

  it('ningún componente escribe un radio a mano en un estilo en línea', () => {
    const found = offenders(
      tsxFiles(),
      (file) => readFileSync(file, 'utf8'),
      /borderRadius/,
      (_file, line) => /borderRadius: 'var\(--radius-(?:mark|sm|md)\)'/.test(line),
    );
    expect(found).toStrictEqual([]);
  });

  it.each([
    'border-radius: 8px;',
    'border-top-left-radius: 8px;',
    'border-start-start-radius: 50%;',
    'border-radius: var(--radius-lg);',
  ])('la regla de los radios ve «%s»', (line) => {
    expect(RADIUS.test(line) && !TOKEN_RADIUS.test(line)).toBe(true);
  });

  it('el foco de teclado se ve en toda la app, a 2 px y en el azul del pelo', () => {
    expect(BASE).toMatch(
      /\n:focus-visible \{\s*outline: 2px solid var\(--focus\);\s*outline-offset: 2px;/,
    );
  });

  it('solo el campo de la conversación quita su contorno, y su muelle enseña el foco', () => {
    expect(offenders(cssFiles(), cssWithoutInputRule, NO_OUTLINE)).toStrictEqual([]);
    expect(readCss(DOCK)).toMatch(INPUT_RULE);
    expect(readCss(DOCK)).toMatch(/\.inputDock:focus-within \{\s*border-color: var\(--focus\);/);
  });

  it.each([
    ['outline: none;', true],
    ['outline: 0;', true],
    ['outline-style: none;', true],
    ['outline-width: 0;', true],
    ['outline: 2px solid transparent;', true],
    ['outline: 2px solid var(--focus);', false],
    ['outline-offset: 0;', false],
  ])('la regla del contorno, ante «%s»: %s', (line, hit) => {
    expect(NO_OUTLINE.test(line)).toBe(hit);
  });

  it('con «reducir movimiento» las hojas no animan ni hacen transiciones', () => {
    expect(BASE).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{[^}]*animation: none !important;\s*transition: none !important;/,
    );
  });

  it('sin latido, «en curso» no se queda en tres cuadrados llenos', () => {
    expect(MARKS).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.busy \.mark:nth-child\(2\) \{\s*opacity: 0\.6;\s*\}\s*\.busy \.mark:nth-child\(3\) \{\s*opacity: 0\.3;/,
    );
  });
});
