/**
 * Sidebar — navegación entre los tres destinos, con el sitio reservado para
 * el modo overlay, que aún no existe. Los tres cuadrados de la marca la
 * ocultan y la vuelven a sacar: se quedan siempre en la esquina.
 *
 * Componente "dumb": recibe el destino activo y un callback de cambio.
 * No conoce el bus ni el state del companion.
 */

import { IconChat, IconOverlay, IconShiro, IconSystem } from '../components/Icons';
import { BrandMark, NewsMark } from '../components/Marks';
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
  hidden: boolean;
  onToggle: () => void;
  /** «2 avisos», si los hay: se marca en Conversación cuando se mira otra cosa. */
  notices?: string | undefined;
}

export function Sidebar({
  active,
  onChange,
  hidden,
  onToggle,
  notices,
}: SidebarProps): JSX.Element {
  return (
    <div className={hidden ? styles.corner : styles.sidebar}>
      <button
        type="button"
        className={styles.logo}
        aria-label="Menú"
        aria-expanded={!hidden}
        title={hidden ? 'Mostrar el menú' : 'Ocultar el menú'}
        onClick={onToggle}
      >
        <BrandMark />
      </button>
      {!hidden && (
        <nav className={styles.nav} aria-label="Secciones">
          {SCREENS.map((s) => {
            const Icon = ICONS[s.id];
            const flagged = s.id === 'chat' && active !== 'chat' && notices !== undefined;
            return (
              <button
                key={s.id}
                type="button"
                className={`${styles.item} ${active === s.id ? styles.active : ''}`}
                aria-current={active === s.id ? 'page' : undefined}
                aria-label={flagged ? `${s.label}, ${notices}` : undefined}
                title={flagged ? notices : undefined}
                onClick={() => {
                  onChange(s.id);
                }}
              >
                <Icon />
                {flagged && (
                  <span className={styles.flag}>
                    <NewsMark />
                  </span>
                )}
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
      )}
    </div>
  );
}
