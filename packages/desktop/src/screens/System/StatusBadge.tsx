/**
 * StatusBadge — la etiqueta de un servicio o de una clave en Sistema: distingue
 * lo activo, lo que está a medias, lo caído y lo que no se sabe.
 */

import { MarkBadge } from './MarkBadge';

export function StatusBadge({
  ok,
  checking,
  unknown = false,
  notReady,
  problem,
}: {
  ok: boolean;
  checking: boolean;
  /** Sin reporte porque el core-host no responde: no se sabe, no es «no detectado». */
  unknown?: boolean;
  /** El servicio responde pero aún no está listo: se dice qué espera, no «activo». */
  notReady?: string;
  /** El servicio responde pero le falta algo que hay que arreglar. */
  problem?: string;
}): JSX.Element {
  if (unknown) return <MarkBadge state="unknown">sin datos</MarkBadge>;
  if (problem !== undefined) return <MarkBadge state="down">{problem}</MarkBadge>;
  if (notReady !== undefined) return <MarkBadge state="partial">{notReady}</MarkBadge>;
  if (checking) return <MarkBadge state="busy">comprobando</MarkBadge>;
  return ok ? (
    <MarkBadge state="ok">activo</MarkBadge>
  ) : (
    <MarkBadge state="down">no detectado</MarkBadge>
  );
}
