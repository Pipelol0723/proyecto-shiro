/**
 * La forma del tema: radios de 2, 4 y 6 px y nada redondo salvo el orbe; el
 * foco de teclado a la vista y, con «reducir movimiento», ninguna animación.
 */

import { relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SRC, cssFiles, readCss } from './tokens';

const BASE = readCss(resolve(SRC, 'themes/base.css'));
const ORB = resolve(SRC, 'components/Orb/Orb.module.css');
const DOCK = resolve(SRC, 'screens/Conversation/ConversationScreen.module.css');

/** Dónde está cada línea que cumple `pattern` y no pasa por `allowed`. */
function offenders(pattern: RegExp, allowed: (file: string, line: string) => boolean): string[] {
  return cssFiles().flatMap((file) =>
    readCss(file)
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
      /border-radius/,
      (file, line) =>
        /^border-radius: var\(--radius-(mark|sm|md)\);$/.test(line) ||
        (file === ORB && line === 'border-radius: 50%;'),
    );
    expect(found).toStrictEqual([]);
  });

  it('el foco de teclado se ve en toda la app, a 2 px y en el azul del pelo', () => {
    expect(BASE).toMatch(
      /\n:focus-visible \{\s*outline: 2px solid var\(--focus\);\s*outline-offset: 2px;/,
    );
  });

  it('solo el campo de la conversación quita su contorno, y su muelle enseña el foco', () => {
    expect(offenders(/outline(-width)?:\s*(none|0)\b/, (file) => file === DOCK)).toStrictEqual([]);
    expect(readCss(DOCK)).toMatch(/\.inputDock:focus-within \{\s*border-color: var\(--focus\);/);
  });

  it('con «reducir movimiento» no se anima nada', () => {
    expect(BASE).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{[^}]*animation: none !important;/,
    );
  });
});
