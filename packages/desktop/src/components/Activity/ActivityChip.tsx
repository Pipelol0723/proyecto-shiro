/**
 * ActivityChip — etiqueta de la cabecera con el modo de actividad puesto
 * (ADR 0037 §6). Sin modo no pinta nada. Con un modo público lo dice: es lo
 * que el dueño tiene que poder ver de un vistazo antes de escribir.
 */

import type { ActivityMode } from '@proyecto-shiro/core';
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

export function ActivityChip(): JSX.Element | null {
  const [{ activity }] = useCompanion();
  if (activity === null) return null;

  const mode = activity.mode === null ? null : MODE_LABEL[activity.mode];
  const isPublic = activity.scope === 'public';
  if (mode === null && !isPublic) return null;

  let text = mode ?? 'Modo público';
  if (mode !== null && isPublic) text = `${mode} · público`;
  return (
    <span
      className={isPublic ? `${styles.chip} ${styles.public}` : styles.chip}
      role="status"
      title={isPublic ? PUBLIC_DETAIL : QUIET_DETAIL}
    >
      {text}
    </span>
  );
}
