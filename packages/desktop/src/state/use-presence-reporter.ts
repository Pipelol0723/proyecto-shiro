/**
 * usePresenceReporter — este cliente le cuenta al servidor lo que sabe de sí
 * mismo (ADR 0036, §4): si su ventana está a la vista, si tiene la voz
 * silenciada y si el dueño tiene un mensaje a medias. Del mensaje viaja un sí
 * o un no, nunca el texto.
 *
 * Lo manda al quedar conectado y cuando cambia algo. No repite un informe
 * igual mientras la conexión siga viva; tras una reconexión lo manda otra vez,
 * porque el servidor olvida el anterior en cada conexión.
 */
import { useEffect, useRef } from 'react';
import type { EventMap, IEventBus } from '@proyecto-shiro/core';
import { useAudio } from '../audio/use-audio';
import type { ConnectionSource } from '../connection/connection-context';
import { useConnectionSource } from '../connection/use-connection';
import { useBus } from '../use-bus';
import { LOCAL_USER_ID } from './local-user';

/** El último informe mandado, con el bus y la conexión por los que salió. */
interface SentReport {
  bus: IEventBus<EventMap>;
  source: ConnectionSource;
  payload: EventMap['presence:reported'];
}

/**
 * Se monta una sola vez, donde viva toda la sesión de la app. `composing` lo
 * sabe la pantalla de conversación: fuera de ella es `false`.
 */
export function usePresenceReporter(composing: boolean): void {
  const bus = useBus();
  const source = useConnectionSource();
  const { muted } = useAudio();
  const last = useRef<SentReport | null>(null);

  useEffect(() => {
    function report(): void {
      if (source.getState() !== 'open') {
        last.current = null;
        return;
      }

      const visible = document.visibilityState === 'visible';
      const previous = last.current;
      if (
        previous?.bus === bus &&
        previous.source === source &&
        previous.payload.visible === visible &&
        previous.payload.muted === muted &&
        previous.payload.composing === composing
      ) {
        return;
      }

      const payload = { userId: LOCAL_USER_ID, visible, muted, composing };
      last.current = { bus, source, payload };
      void bus.emit('presence:reported', payload);
    }

    // Escucha el transporte directamente, no su estado en React: si se cae
    // y vuelve en el mismo ciclo, React vería «abierto» las dos veces y el
    // informe de la reconexión no saldría.
    const unsubscribe = source.onStateChange(report);
    document.addEventListener('visibilitychange', report);
    report();
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', report);
    };
  }, [bus, source, muted, composing]);
}
