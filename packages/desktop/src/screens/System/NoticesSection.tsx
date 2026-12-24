/**
 * NoticesSection — si esta copia de la app enseña los avisos del servidor
 * como notificación del sistema (ADR 0036, nota de SE-2).
 *
 * Es una preferencia de cada copia, guardada en `localStorage`, y viene
 * apagada: el permiso del navegador solo se puede pedir con un gesto del
 * dueño, y una notificación que nadie pidió molesta. Qué avisos manda el
 * servidor se decide en el archivo de configuración; aquí solo se elige si
 * esta copia los enseña. «Probar» saca una de muestra para ver que funciona.
 */

import { useId, useState } from 'react';
import { readNoticesEnabled, writeNoticesEnabled } from '../../notices/notice-preference';
import {
  notificationAccess,
  requestNotificationAccess,
  showSystemNotification,
} from '../../notices/system-notification';
import styles from './SystemScreen.module.css';

export function NoticesSection({ hidden = false }: { hidden?: boolean }): JSX.Element {
  const id = useId();
  const [enabled, setEnabled] = useState(readNoticesEnabled);
  const [access, setAccess] = useState(notificationAccess);
  const [testFailed, setTestFailed] = useState(false);

  // La casilla no se bloquea mientras se pide el permiso: donde esa petición
  // no contesta nunca, se quedaría bloqueada hasta salir de la pantalla.
  async function changeEnabled(checked: boolean): Promise<void> {
    setTestFailed(false);
    let currentAccess = notificationAccess();
    if (checked && currentAccess === 'default') {
      currentAccess = await requestNotificationAccess();
    }

    if (!checked || currentAccess === 'granted') writeNoticesEnabled(checked);
    setEnabled(readNoticesEnabled());
    setAccess(notificationAccess());
  }

  // Con la marca guardada y el permiso sin dar (el navegador lo olvidó), lo
  // pide «Probar»: el clic es el gesto que hace falta para pedirlo.
  async function testNotification(): Promise<void> {
    setTestFailed(false);
    if (notificationAccess() === 'default') await requestNotificationAccess();
    const shown = showSystemNotification({
      id: 'shiro-notice-test',
      title: 'Shiro',
      body: 'Así te avisaré de un recordatorio.',
      sticky: false,
    });
    // Sin permiso no hay fallo que contar: ya lo dice su propio mensaje.
    setTestFailed(!shown && notificationAccess() === 'granted');
    setAccess(notificationAccess());
  }

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Avisos</h2>
      <p className={styles.notice}>
        Si Shiro dice un recordatorio y no estás delante, puede avisarte además con una notificación
        del sistema. Se activa en cada copia de la app. Qué recordatorios salen así se decide en el
        archivo de configuración, en el bloque <code>notices:</code>.
      </p>

      <label className={styles.initiativeOption}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={access === 'unsupported'}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-description`}
          onChange={(event) => {
            void changeEnabled(event.currentTarget.checked);
          }}
        />
        <span>
          <span id={`${id}-label`}>Avisarme con una notificación del sistema</span>
          <span id={`${id}-description`} className={styles.initiativeDescription}>
            Con un modo público puesto no sale ninguna.
          </span>
        </span>
      </label>

      {access === 'unsupported' && (
        <p className={styles.degraded} role="status">
          Esta copia de la app no puede mostrar notificaciones.
        </p>
      )}
      {access === 'denied' && (
        <p className={styles.degraded} role="status">
          Las notificaciones de esta app están bloqueadas en el sistema o en el navegador.
          Permítelas en sus ajustes y vuelve a activarlo.
        </p>
      )}
      {enabled && access === 'default' && (
        <p className={styles.degraded} role="status">
          Falta el permiso de notificaciones: pulsa «Probar» para darlo.
        </p>
      )}
      {hidden && (
        <p className={styles.degraded} role="status">
          Hay un modo público puesto: ahora no sale ninguna.
        </p>
      )}

      <div className={styles.memoryActions}>
        <button
          type="button"
          className={styles.memoryButton}
          disabled={!enabled || access === 'denied' || access === 'unsupported'}
          onClick={() => {
            void testNotification();
          }}
        >
          Probar
        </button>
      </div>
      {testFailed && (
        <p className={styles.degraded} role="status">
          No se pudo mostrar la notificación.
        </p>
      )}
    </div>
  );
}
