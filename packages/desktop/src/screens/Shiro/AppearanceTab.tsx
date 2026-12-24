/**
 * AppearanceTab — cómo se ve Shiro: el avatar en grande (Live2D, la chibi o
 * el Orbe, el que esté disponible) y al lado un panel con el modelo.
 *
 * Con RD-8 el panel pasa a ser la lista real de modelos.
 */

import { Avatar } from '../../components/Avatar';
import { TabLead } from '../../layout';
import { useCompanion } from '../../state/use-companion';
import { useAudio } from '../../audio/use-audio';
import styles from './AppearanceTab.module.css';

export function AppearanceTab(): JSX.Element {
  const [state] = useCompanion();
  const { audioElement } = useAudio();

  return (
    <div className={styles.screen}>
      <section className={styles.stage}>
        <Avatar
          emotion={state.emotion}
          speaking={state.speaking}
          listening={state.listening}
          thinking={state.thinking}
          size={420}
          audioElement={audioElement}
        />
      </section>

      <aside className={styles.sidebar}>
        <TabLead>
          Así me ves. Me dibuja el primer modelo que esté disponible y, si no hay ninguno, el orbe.
        </TabLead>

        <section className={`${styles.card} ${styles.cardActive}`}>
          <div className={styles.cardHead}>
            <h2 className={styles.cardTitle}>Live2D — Hiyori (placeholder)</h2>
            <span className={styles.badge}>activo</span>
          </div>
          <p className={styles.bodyText}>
            Modelo placeholder del Cubism SDK. Si los assets propietarios no están descargados, esta
            vista cae automáticamente al Orbe.
          </p>
          <ul className={styles.checks}>
            <li>Cambia expresión por emoción del LLM</li>
            <li>Lip-sync con el audio del TTS (próximo PR)</li>
            <li>Animación idle automática</li>
            <li>Cap de 30 fps para hardware actual</li>
          </ul>
        </section>

        <section className={`${styles.card} ${styles.cardDisabled}`}>
          <div className={styles.cardHead}>
            <h2 className={styles.cardTitle}>Modelo definitivo</h2>
            <span className={styles.badge}>pendiente</span>
          </div>
          <p className={styles.bodyText}>
            El modelo final de Shiro se elegirá tras probar el placeholder. El upload / swap de
            modelos vendrá en su propio hito.
          </p>
        </section>
      </aside>
    </div>
  );
}
