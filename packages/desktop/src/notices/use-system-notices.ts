/**
 * Escucha los avisos durante toda la sesión, para que salgan desde cualquier
 * pantalla (ADR 0036, nota de SE-2). El servidor ya decidió que toca avisar;
 * aquí solo se comprueba que el evento vale, que el dueño lo activó en esta
 * copia y que no hay un modo público puesto: con uno el servidor no manda
 * ninguno, y si llegara no se enseña.
 */

import { useCompanion } from '../state/use-companion';
import { useBusEvent } from '../use-bus';
import { readNoticesEnabled } from './notice-preference';
import { readNotice } from './notice-report';
import { showSystemNotification } from './system-notification';

/** Enseña como notificación del sistema los avisos que pide el servidor. */
export function useSystemNotices(): void {
  const [{ activity }] = useCompanion();

  useBusEvent('notice:raised', (payload) => {
    const notice = readNotice(payload);
    if (notice?.channel !== 'desktop' || activity?.scope === 'public') return;
    if (!readNoticesEnabled()) return;

    showSystemNotification({
      id: notice.id,
      title: 'Shiro',
      body: notice.text,
      sticky: notice.importance === 'high',
    });
  });
}
