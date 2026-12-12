/**
 * Lectura de los tokens del tema para las pruebas: saca las variables de
 * `shiro.css` y resuelve los `var(--x)` hasta dar con el valor.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const SRC = resolve(__dirname, '../../src');

/** El único archivo que puede escribir un color: el tema. */
export const THEME_FILE = resolve(SRC, 'themes/shiro.css');

const PALETTE_FILE = resolve(__dirname, '../../../../docs/design/shiro-design-master/palette.json');

function rawTokens(): Map<string, string> {
  const css = readFileSync(THEME_FILE, 'utf8');
  const tokens = new Map<string, string>();
  for (const match of css.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) {
    tokens.set(match[1]!, match[2]!.trim());
  }
  return tokens;
}

/** Valor final de un token, en minúsculas; `null` si el tema no lo define. */
export function token(name: string): string | null {
  const tokens = rawTokens();
  let value = tokens.get(name);
  for (let hops = 0; value !== undefined && hops < 8; hops += 1) {
    const ref = /^var\((--[a-z0-9-]+)\)$/.exec(value);
    if (!ref) return value.toLowerCase();
    value = tokens.get(ref[1]!);
  }
  return null;
}

/** Los colores canónicos de Shiro, por nombre, en minúsculas. */
export function palette(): Record<string, string> {
  const file = JSON.parse(readFileSync(PALETTE_FILE, 'utf8')) as {
    colors: Record<string, { hex: string }>;
  };
  return Object.fromEntries(
    Object.entries(file.colors).map(([name, color]) => [name, color.hex.toLowerCase()]),
  );
}

/** Todas las hojas de estilos de la app, con ruta absoluta. */
export function cssFiles(dir: string = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
}

/** Una hoja de estilos sin comentarios, con los saltos de línea en su sitio. */
export function readCss(file: string): string {
  return readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, ' '),
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(hex.replace('#', '').slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Relación de contraste WCAG 2.x entre dos colores `#rrggbb`. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Mezcla `share` (de 0 a 1) de `over` sobre `under`, como `color-mix` con transparente. */
export function blend(over: string, under: string, share: number): string {
  const channel = (hex: string, i: number): number =>
    parseInt(hex.replace('#', '').slice(i, i + 2), 16);
  return `#${[0, 2, 4]
    .map((i) => Math.round(channel(under, i) + (channel(over, i) - channel(under, i)) * share))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')}`;
}
