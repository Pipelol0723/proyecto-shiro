/**
 * ActivityChip — etiqueta de la cabecera con el modo de actividad puesto
 * (ADR 0037 §6). Sin modo no pinta nada. Con un modo público lo dice: es lo
 * que el dueño tiene que poder ver de un vistazo antes de escribir.
 *
 * Si OBS emite y el modo no es público, lo avisa con un texto fijo
 * (ADR 0039 §1). No cambia nada más: el modo lo sigue poniendo el dueño.
 */

import type { ActivityMode } from '@proyecto-shiro/core';
import { obsIsStreaming } from '../../state/sense-report';
import { useCompanion } from '../../state/use-companion';
import styles from './ActivityChip.module.css';

const MODE_LABEL: Record<ActivityMode, string | null> = {
  none: null,
  gaming: 'Jugando',
  streaming: 'En directo',
};

const PUBLIC_DETAIL =
  'Lo que habláis ahora es público: va a una memoria aparte y Shiro no usa tu memoria privada ni tus apuntes.';
const QUIET_DETAIL = 'Shiro no empieza a hablar por su cuenta mientras este modo esté puesto.';
const UNMARKED_TEXT = 'OBS emite · modo privado';
const UNMARKED_DETAIL =
  'OBS está emitiendo y no hay un modo público puesto: Shiro te sigue tratando como en privado. Si estás en directo, pon «En directo» en Sistema → Módulos y ajustes.';

export function ActivityChip(): JSX.Element | null {
  const [{ activity, senses }] = useCompanion();
  if (activity === null) return null;

  const mode = activity.mode === null ? null : MODE_LABEL[activity.mode];
  const isPublic = activity.scope === 'public';
  const unmarked = !isPublic && obsIsStreaming(senses);
  if (mode === null && !isPublic && !unmarked) return null;

  let text = mode ?? 'Modo público';
  if (mode !== null && isPublic) text = `${mode} · público`;
  if (unmarked) text = mode === null ? UNMARKED_TEXT : `${mode} · ${UNMARKED_TEXT}`;
  let detail = isPublic ? PUBLIC_DETAIL : QUIET_DETAIL;
  // Con un modo privado puesto, el aviso se suma a su explicación.
  if (unmarked) detail = mode === null ? UNMARKED_DETAIL : `${QUIET_DETAIL} ${UNMARKED_DETAIL}`;
  return (
    <span
      className={isPublic || unmarked ? `${styles.chip} ${styles.public}` : styles.chip}
      role="status"
      title={detail}
    >
      {text}
    </span>
  );
}
