/**
 * Header — barra superior con el título de la pantalla activa. Las
 * pantallas pueden inyectar children para añadir controles propios
 * (chips de estado, etc.).
 */

import type { ReactNode } from 'react';
import { SCREENS, type ScreenId } from './types';
import styles from './Header.module.css';

export interface HeaderProps {
  screen: ScreenId;
  children?: ReactNode;
}

export function Header({ screen, children }: HeaderProps): JSX.Element {
  const screenDef = SCREENS.find((s) => s.id === screen);

  return (
    <header className={styles.header}>
      <div className={styles.brand}>
        <span className={styles.title}>Shiro</span>
        <span className={styles.sep}>/</span>
        <span className={styles.screen}>{screenDef?.label ?? screen}</span>
      </div>
      <div className={styles.tools}>{children}</div>
    </header>
  );
}
