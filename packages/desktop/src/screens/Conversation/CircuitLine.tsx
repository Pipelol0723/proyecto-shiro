/** El circuito de su uniforme, a cada lado de Shiro. Adorno. */

import styles from './ConversationScreen.module.css';

export function CircuitLine({ flipped = false }: { flipped?: boolean }): JSX.Element {
  return (
    <svg
      className={flipped ? `${styles.circuit} ${styles.flipped}` : styles.circuit}
      viewBox="0 0 150 40"
      width="150"
      height="40"
      aria-hidden="true"
    >
      <path d="M0 28H66L82 12H118" />
      <rect x="124" y="9" width="6" height="6" />
      <rect x="134" y="9" width="6" height="6" />
      <rect x="144" y="9" width="6" height="6" />
    </svg>
  );
}
