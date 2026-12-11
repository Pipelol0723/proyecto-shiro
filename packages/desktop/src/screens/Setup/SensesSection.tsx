/**
 * SensesSection — cómo va cada sentido encendido (ADR 0038 §9 y §10).
 *
 * Solo enseña. Los sentidos se encienden en el archivo de configuración
 * mientras el bus no tenga token, así que aquí no hay nada que pulsar. Lo que
 * pinta es lo último que anunció el servidor (`sense:changed`).
 *
 * Con un modo público puesto no se enseña lo que saben los sentidos
 * privados: el servidor deja de mandarlo, y lo que hubiera llegado antes
 * tampoco se pinta. Lo de un sentido público (OBS) se sigue enseñando: ya lo
 * ve quien mira el directo (ADR 0039 §2).
 *
 * De un sentido que esta app no conoce se enseña el estado, no los datos:
 * no sabría contarlos.
 */

import type { SenseReport } from '../../state/sense-report';
import { isPrivateSense, senseDetail, senseName, STATUS_LABELS } from './sense-copy';
import styles from './SetupScreen.module.css';

export interface SensesSectionProps {
  connected: boolean;
  senses: readonly SenseReport[];
  /** Con un modo público puesto no se enseña lo que saben los privados (ADR 0038 §10). */
  hidden?: boolean;
}

export function SensesSection({
  connected,
  senses,
  hidden = false,
}: SensesSectionProps): JSX.Element {
  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Sentidos</h2>
      <p className={styles.notice}>
        Lo que Shiro lee de fuera de la app. Aquí solo se ve cómo van: se encienden y se apagan en
        el archivo de configuración, en el bloque <code>senses:</code>.
      </p>
      {!connected && (
        <p className={styles.degraded} role="status">
          Esperando al core-host…
        </p>
      )}
      {connected && senses.length === 0 && (
        <p className={styles.notice}>No hay ningún sentido encendido.</p>
      )}
      {connected && hidden && senses.some(({ id }) => isPrivateSense(id)) && (
        <p className={styles.notice}>
          Con un modo público puesto no se enseña lo que saben los sentidos privados. Volverás a
          verlo al quitarlo.
        </p>
      )}
      {connected && senses.length > 0 && (
        <ul className={styles.notesList}>
          {senses.map((sense) => {
            const name = senseName(sense.id);
            const detail = senseDetail(sense, hidden);
            const badge = {
              ok: styles.badgeOk,
              unknown: styles.badgeChecking,
              failing: styles.badgeDown,
            }[sense.status];
            return (
              <li key={sense.id} className={styles.noteRow}>
                <div className={styles.noteText}>
                  {name ?? <code>{sense.id}</code>}
                  {detail !== undefined && <span className={styles.noteKind}>{detail}</span>}
                </div>
                <span className={`${styles.badge} ${badge}`}>{STATUS_LABELS[sense.status]}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
