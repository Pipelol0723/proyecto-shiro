/** ShortcutsSection — la referencia de atajos de teclado. */

import styles from './SystemScreen.module.css';

interface Shortcut {
  keys: readonly string[];
  desc: string;
}

const SHORTCUTS: readonly Shortcut[] = [
  { keys: ['Space'], desc: 'Mantener para hablar (push-to-talk)' },
  { keys: ['M'], desc: 'Alternar micrófono (toggle)' },
  { keys: ['Cmd', '/'], desc: 'Mostrar/ocultar chat' },
  { keys: ['Cmd', 'Shift', 'O'], desc: 'Modo overlay flotante' },
  { keys: ['Esc'], desc: 'Cancelar / salir de overlay' },
] as const;

export function ShortcutsSection(): JSX.Element {
  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Atajos de teclado</h2>
      <ul className={styles.shortcuts}>
        {SHORTCUTS.map((s) => (
          <li key={s.desc} className={styles.shortcut}>
            <span className={styles.desc}>{s.desc}</span>
            <span className={styles.keys}>
              {s.keys.map((k, i) => (
                <span key={`${k}-${String(i)}`} className={styles.kbd}>
                  {k}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
