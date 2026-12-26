/**
 * La etiqueta de estado de Sistema: un cuadrado y dos o tres palabras.
 *
 * El cuadrado dice el estado por su forma (lleno, medio, hueco) y el color lo
 * acompaña; el texto lo dice con palabras.
 */

import type { ReactNode } from 'react';
import { BusyMark, StatusMark, type MarkState } from '../../components/Marks';
import styles from './SystemScreen.module.css';

export type BadgeState = MarkState | 'busy';

// «Listo» no lleva tono: lo dice el cuadrado lleno.
const TONES: Record<BadgeState, string | undefined> = {
  ok: undefined,
  partial: styles.badgePartial,
  down: styles.badgeDown,
  unknown: styles.badgeChecking,
  busy: styles.badgeChecking,
};

export function MarkBadge({
  state,
  children,
}: {
  state: BadgeState;
  children: ReactNode;
}): JSX.Element {
  return (
    <span className={`${styles.badge} ${TONES[state] ?? ''}`} data-state={state}>
      {state === 'busy' ? <BusyMark /> : <StatusMark state={state} />}
      {children}
    </span>
  );
}
