/**
 * useWakeUp — cómo va el arranque visto desde el cliente, y el último informe
 * de salud para el escenario de la conversación (RD-3).
 *
 * Vive por encima de las pantallas: si ya habló alguna vez con el servidor y
 * cuánto hace que se cayó no puede olvidarse al cambiar de destino.
 */

import { useEffect, useState } from 'react';
import type { SystemHealthReport } from '@proyecto-shiro/core';
import { useConnectionState } from '../connection/use-connection';
import { useDisconnectedFor } from '../connection/use-disconnected-for';
import { useBus, useBusEvent } from '../use-bus';

/** Cuánto se busca el servidor antes de decir que no aparece. */
const SEARCH_MS = 15_000;
/** Cuánto se espera el primer informe, que el servidor manda al conectar. */
const FIRST_REPORT_MS = 3_000;
/** Cada cuánto se pregunta si Whisper ha vuelto. */
const DEAF_RECHECK_MS = 30_000;

export interface WakeUp {
  /**
   * `searching` y `unreached`: el servidor aún no ha contestado nunca, y en el
   * segundo ya son demasiados segundos. `waking`: conectado, sin su primer
   * informe. `awake`: arrancó. `lost`: hubo conexión y lleva más de un momento
   * caída; al volver sigue donde estaba.
   */
  phase: 'searching' | 'unreached' | 'waking' | 'awake' | 'lost';
  health: SystemHealthReport | null;
}

export function useWakeUp(): WakeUp {
  const bus = useBus();
  const open = useConnectionState() === 'open';
  const away = useDisconnectedFor();
  const [met, setMet] = useState(false);
  const [unreached, setUnreached] = useState(false);
  const [noReport, setNoReport] = useState(false);
  const [health, setHealth] = useState<SystemHealthReport | null>(null);

  useBusEvent('system:health', (report) => {
    setHealth(report);
  });

  useEffect(() => {
    if (open) setMet(true);
  }, [open]);

  useEffect(() => {
    if (open || met) return;
    const timer = setTimeout(() => {
      setUnreached(true);
    }, SEARCH_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [open, met]);

  const awake = health !== null || noReport;
  useEffect(() => {
    if (!open || awake) return;
    const timer = setTimeout(() => {
      setNoReport(true);
      void bus.emit('system:health-check', {});
    }, FIRST_REPORT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [bus, open, awake]);

  // Whisper se enciende aparte y nadie avisa: con la ventana a la vista, se pregunta.
  const deaf = open && health?.services.whisper === 'down';
  useEffect(() => {
    if (!deaf) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void bus.emit('system:health-check', {});
    }, DEAF_RECHECK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [bus, deaf]);

  if (met && away) return { phase: 'lost', health };
  if (awake) return { phase: 'awake', health };
  if (open || met) return { phase: 'waking', health };
  return { phase: unreached ? 'unreached' : 'searching', health };
}
