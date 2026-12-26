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
  /** «2 avisos», si los hay: se marcan cuando se mira otra pantalla. */
  notices?: string | undefined;
}

export function Sidebar({
  active,
  onChange,
  hidden,
  onToggle,
  notices,
}: SidebarProps): JSX.Element {
  // Con el menú oculto, la marca la llevan los cuadrados que lo abren.
  const away = active === 'chat' ? undefined : notices;
  const behindMenu = hidden && away !== undefined;
  return (
    <div className={hidden ? styles.corner : styles.sidebar}>
      <button
        type="button"
        className={styles.logo}
        aria-label={behindMenu ? `Menú, ${away} en Conversación` : 'Menú'}
        aria-expanded={!hidden}
        title={hidden ? 'Mostrar el menú' : 'Ocultar el menú'}
        onClick={onToggle}
      >
        <BrandMark />
        {behindMenu && <Flag />}
      </button>
      {!hidden && (
        <nav className={styles.nav} aria-label="Secciones">
          {SCREENS.map((s) => {
            const Icon = ICONS[s.id];
            const flagged = s.id === 'chat' && away !== undefined;
            return (
              <button
                key={s.id}
                type="button"
                className={`${styles.item} ${active === s.id ? styles.active : ''}`}
                aria-current={active === s.id ? 'page' : undefined}
                aria-label={flagged ? `${s.label}, ${away}` : undefined}
                title={flagged ? away : undefined}
                onClick={() => {
                  onChange(s.id);
                }}
              >
                <Icon />
                {flagged && <Flag />}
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

function Flag(): JSX.Element {
  return (
    <span className={styles.flag}>
      <NewsMark />
    </span>
  );
}
