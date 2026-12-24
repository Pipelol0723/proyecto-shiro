/**
 * Header — la cabecera común a los tres destinos: el nombre del destino, que
 * es el título de la página, y a la derecha lo que tiene que verse siempre
 * (el modo de actividad y el gasto), que llega como `children`.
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
      <h1 className={styles.title}>{screenDef?.label ?? screen}</h1>
      <div className={styles.tools}>{children}</div>
    </header>
  );
}
