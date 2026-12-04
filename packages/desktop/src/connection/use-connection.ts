/**
 * useConnectionState — estado actual de la conexión con el core-host.
 *
 * Separado de `connection-context.tsx` por la convención de Fast Refresh
 * (un archivo solo exporta componentes). Fuera de un `ConnectionProvider`
 * devuelve `'open'`.
 */

import { useCallback, useContext, useSyncExternalStore } from 'react';
import type { TransportState } from '@proyecto-shiro/core';
import { ConnectionContext, type ConnectionSource } from './connection-context';

/**
 * El transporte observable, para quien necesita cada transición y no solo el
 * estado que React tiene en este render (el informe de presencia).
 */
export function useConnectionSource(): ConnectionSource {
  return useContext(ConnectionContext);
}

export function useConnectionState(): TransportState {
  const source = useConnectionSource();
  const subscribe = useCallback((onChange: () => void) => source.onStateChange(onChange), [source]);
  // `getState` de un transport real es un método de clase: hay que llamarlo
  // con su receptor, no pasarlo suelto (React lo invoca sin `this`).
  const getSnapshot = useCallback(() => source.getState(), [source]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
