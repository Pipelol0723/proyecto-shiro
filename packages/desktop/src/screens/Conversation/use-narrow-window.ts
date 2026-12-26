/** `true` si el escenario y el historial abierto no caben juntos en la ventana. */

import { useSyncExternalStore } from 'react';

const QUERY = '(max-width: 1000px)';

function subscribe(onChange: () => void): () => void {
  // jsdom no trae `matchMedia`: allí la ventana cuenta como ancha.
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia(QUERY);
  query.addEventListener('change', onChange);
  return () => {
    query.removeEventListener('change', onChange);
  };
}

function isNarrow(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(QUERY).matches;
}

export function useNarrowWindow(): boolean {
  return useSyncExternalStore(subscribe, isNarrow);
}
