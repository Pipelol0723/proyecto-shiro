/**
 * Stage — wrapper de preview compartido por las cards de Shiro UI Kit.
 *
 * Pinta el fondo y el texto con las variables del tema «Shiro», que viven en
 * `:root` (las registra el import de `themes` en `ds-entry.tsx`).
 *
 * No es un componente del DS: es andamiaje de composición para las previews.
 */
import * as React from 'react';

export function Stage({
  children,
  padding = 28,
  gap = 22,
}: {
  children: React.ReactNode;
  padding?: number;
  gap?: number;
}): JSX.Element {
  return (
    <div
      style={{
        padding,
        gap,
        background: 'var(--bg)',
        color: 'var(--ink)',
        fontFamily: 'var(--font-body, system-ui, sans-serif)',
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 140,
        borderRadius: 16,
      }}
    >
      {children}
    </div>
  );
}
