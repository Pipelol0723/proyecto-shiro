/**
 * TabbedPage — el marco de un destino con apartados: la fila de pestañas,
 * siempre a la vista, y debajo el apartado abierto, que es lo que se desplaza.
 *
 * No guarda cuál está abierto: lo dice quien la usa, para que cada destino lo
 * recuerde al ir y volver.
 */

import type { ReactNode } from 'react';
import type { TabDef } from './types';
import styles from './TabbedPage.module.css';

export interface TabbedPageProps<T extends string> {
  /** Nombre accesible de la fila de pestañas. */
  label: string;
  tabs: readonly TabDef<T>[];
  active: T;
  onChange: (next: T) => void;
  children: ReactNode;
}

export function TabbedPage<T extends string>({
  label,
  tabs,
  active,
  onChange,
  children,
}: TabbedPageProps<T>): JSX.Element {
  return (
    <div className={styles.page}>
      <nav className={styles.tabs} aria-label={label}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={active === tab.id ? `${styles.tab} ${styles.active}` : styles.tab}
            aria-current={active === tab.id ? 'page' : undefined}
            onClick={() => {
              onChange(tab.id);
            }}
          >
            {tab.label}
          </button>
        ))}
      </nav>
      {/* Con `key`, cada apartado empieza arriba y no donde se dejó el anterior. */}
      <div key={active} className={styles.body}>
        {children}
      </div>
    </div>
  );
}

/** Lo primero de un apartado: una o dos frases que dicen qué hay en él. */
export function TabLead({ children }: { children: ReactNode }): JSX.Element {
  return <p className={styles.lead}>{children}</p>;
}
