/**
 * useSelfDevStatus — cómo va la sesión de self-improvement (ADR 0023), por los
 * `selfdev:progress` y `selfdev:done` que manda el core-host.
 *
 * El servidor lleva una sola sesión a la vez. El resultado se queda hasta que
 * el dueño lo quita, para no perder el enlace del PR, o hasta que empieza otra.
 * Si la conexión se corta a mitad, no se sabe si sigue (`lost`): el servidor no
 * lo repite al volver, y si se reinició la sesión ya no existe.
 *
 * Los permisos (arrancar la sesión y crear el PR) no pasan por aquí: los pide
 * `ToolApprovalModal`.
 */

import { useCallback, useEffect, useState } from 'react';
import type { EventMap } from '@proyecto-shiro/core';
import { useConnectionState } from '../connection/use-connection';
import { useBusEvent } from '../use-bus';

export type SelfDevPhase = EventMap['selfdev:progress']['phase'];

export interface SelfDevSessionState {
  topic: string;
  phase: SelfDevPhase;
  message?: string | undefined;
  /** Se cortó la conexión desde lo último que se supo. */
  lost: boolean;
}

export type SelfDevResultState = Omit<EventMap['selfdev:done'], 'sessionId'>;

export interface UseSelfDevStatusResult {
  session: SelfDevSessionState | null;
  result: SelfDevResultState | null;
  /** Quita de la vista el resultado, o la sesión de la que no se sabe nada. */
  dismiss: () => void;
}

export function useSelfDevStatus(): UseSelfDevStatusResult {
  const open = useConnectionState() === 'open';
  const [session, setSession] = useState<SelfDevSessionState | null>(null);
  const [result, setResult] = useState<SelfDevResultState | null>(null);

  useBusEvent('selfdev:progress', ({ topic, phase, message }) => {
    setSession({ topic, phase, message, lost: false });
    setResult(null);
  });

  useBusEvent('selfdev:done', ({ sessionId: _sessionId, ...done }) => {
    setSession(null);
    setResult(done);
  });

  useEffect(() => {
    if (!open) setSession((current) => (current === null ? null : { ...current, lost: true }));
  }, [open]);

  const dismiss = useCallback(() => {
    setSession(null);
    setResult(null);
  }, []);

  return { session, result, dismiss };
}
