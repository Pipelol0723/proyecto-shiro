/** Un aviso dentro del escenario: su cuadrado, qué pasó y, si lo hay, a dónde ir. */

import type { ReactNode } from 'react';
import { StatusMark } from '../../components/Marks';
import styles from './Notice.module.css';

export interface NoticeProps {
  children: ReactNode;
  /** `alert` si acaba de fallar algo que el dueño estaba haciendo. */
  role?: 'status' | 'alert';
  action?: { label: string; onClick: () => void } | undefined;
}

export function Notice({ children, role = 'status', action }: NoticeProps): JSX.Element {
  return (
    <div className={styles.notice}>
      <StatusMark state="partial" />
      <p className={styles.text} role={role}>
        {children}
      </p>
      {action !== undefined && (
        <button type="button" className={styles.action} onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
