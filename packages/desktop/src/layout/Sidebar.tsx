/**
 * Sidebar — navegación entre los tres destinos, con el sitio reservado para
 * el modo overlay, que aún no existe.
 *
 * Componente "dumb": recibe el destino activo y un callback de cambio.
 * No conoce el bus ni el state del companion.
 */

import { IconChat, IconOverlay, IconShiro, IconSystem } from '../components/Icons';
import { BrandMark } from '../components/Marks';
import { SCREENS, type ScreenId } from './types';
import styles from './Sidebar.module.css';

const ICONS: Record<ScreenId, () => JSX.Element> = {
  chat: () => <IconChat />,
  shiro: () => <IconShiro />,
  system: () => <IconSystem />,
};

const OVERLAY_HINT = 'Modo overlay: todavía no existe';

export interface SidebarProps {
  active: ScreenId;
  onChange: (next: ScreenId) => void;
}

export function Sidebar({ active, onChange }: SidebarProps): JSX.Element {
  return (
    <nav className={styles.sidebar} aria-label="Secciones">
      <div className={styles.logo}>
        <BrandMark />
      </div>
      {SCREENS.map((s) => {
        const Icon = ICONS[s.id];
        return (
          <button
            key={s.id}
            type="button"
            className={`${styles.item} ${active === s.id ? styles.active : ''}`}
            aria-current={active === s.id ? 'page' : undefined}
            onClick={() => {
              onChange(s.id);
            }}
          >
            <Icon />
            <span className={styles.label}>{s.label}</span>
          </button>
        );
      })}
      <span className={styles.spacer} />
      <button
        type="button"
        className={styles.item}
        disabled
        aria-label={OVERLAY_HINT}
        title={OVERLAY_HINT}
      >
        <IconOverlay />
        <span className={styles.label}>Overlay</span>
      </button>
    </nav>
  );
}
