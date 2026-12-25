/**
 * Iconos SVG inline: los del rediseño, de trazo recto y esquinas vivas.
 *
 * Cada icono es un componente funcional que toma el color del texto que lo
 * rodea.
 */

import type { JSX } from 'react';

interface IconProps {
  size?: number;
}

const SIZE = 22;

function iconProps(size: number): JSX.IntrinsicElements['svg'] {
  return {
    width: size,
    height: size,
    viewBox: '0 0 20 20',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'square',
    strokeLinejoin: 'miter',
    'aria-hidden': true,
  };
}

export function IconChat({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...iconProps(size)}>
      <path d="M3 4h14v10H9l-4 3v-3H3z" />
    </svg>
  );
}

/** Sus auriculares. */
export function IconShiro({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...iconProps(size)}>
      <path d="M4 12V9a6 6 0 0 1 12 0v3" />
      <rect x="3" y="11" width="3" height="5" />
      <rect x="14" y="11" width="3" height="5" />
    </svg>
  );
}

export function IconSystem({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...iconProps(size)}>
      <path d="M3 6h9M15 6h2M3 14h2M8 14h9" />
      <rect x="12" y="4" width="3" height="4" />
      <rect x="5" y="12" width="3" height="4" />
    </svg>
  );
}

export function IconOverlay({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...iconProps(size)}>
      <rect x="3" y="4" width="14" height="12" />
      <rect x="10" y="9" width="5" height="5" />
    </svg>
  );
}

/** Tachado, cuando no hay quien transcriba lo que se diga. */
export function IconMic({
  size = SIZE,
  crossed = false,
}: IconProps & { crossed?: boolean } = {}): JSX.Element {
  return (
    <svg {...iconProps(size)}>
      <rect x="7.5" y="3" width="5" height="9" />
      <path d="M4.5 10a5.5 5.5 0 0 0 11 0M10 15.5V18" />
      {crossed && <path d="M3 3l14 14" />}
    </svg>
  );
}

export function IconSend({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...iconProps(size)}>
      <path d="M17 3 9 11M17 3l-5 14-3-6-6-3z" />
    </svg>
  );
}

export function IconStop({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...iconProps(size)}>
      <rect x="5" y="5" width="10" height="10" />
    </svg>
  );
}
