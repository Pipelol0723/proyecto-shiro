/**
 * Iconos SVG inline para el sidebar.
 *
 * Cada icono es un componente funcional que solo admite el tamaño. Estilo
 * minimal de línea — toma el color del texto que lo rodea.
 *
 * Los de la barra lateral son los del rediseño (RD-2); el micrófono y el de
 * enviar siguen siendo los del primer mockup.
 */

import type { JSX } from 'react';

interface IconProps {
  size?: number;
}

const SIZE = 22;

function svgProps(size: number): JSX.IntrinsicElements['svg'] {
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  };
}

/** Los de la barra lateral: trazo recto y esquinas vivas, como el resto del tema. */
function navProps(size: number): JSX.IntrinsicElements['svg'] {
  return {
    ...svgProps(size),
    viewBox: '0 0 20 20',
    strokeWidth: 1.5,
    strokeLinecap: 'square',
    strokeLinejoin: 'miter',
  };
}

export function IconChat({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...navProps(size)}>
      <path d="M3 4h14v10H9l-4 3v-3H3z" />
    </svg>
  );
}

/** Sus auriculares. */
export function IconShiro({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...navProps(size)}>
      <path d="M4 12V9a6 6 0 0 1 12 0v3" />
      <rect x="3" y="11" width="3" height="5" />
      <rect x="14" y="11" width="3" height="5" />
    </svg>
  );
}

export function IconSystem({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...navProps(size)}>
      <path d="M3 6h9M15 6h2M3 14h2M8 14h9" />
      <rect x="12" y="4" width="3" height="4" />
      <rect x="5" y="12" width="3" height="4" />
    </svg>
  );
}

export function IconOverlay({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...navProps(size)}>
      <rect x="3" y="4" width="14" height="12" />
      <rect x="10" y="9" width="5" height="5" />
    </svg>
  );
}

export function IconMic({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <line x1="12" y1="18" x2="12" y2="22" />
    </svg>
  );
}

export function IconSend({ size = SIZE }: IconProps = {}): JSX.Element {
  return (
    <svg {...svgProps(size)}>
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}
