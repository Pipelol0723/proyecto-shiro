/**
 * ActivitySection — qué está haciendo el dueño (ADR 0035 §7 y ADR 0037 §6).
 *
 * Tres modos. El marcado es el que anunció el servidor: al elegir otro se le
 * pide (`presence:set`) y la marca no cambia hasta que contesta
 * (`presence:changed`). Al poner un modo público el servidor corta antes los
 * turnos privados, así que la respuesta puede tardar lo que tarde en acabar
 * el que esté en marcha.
 *
 * Qué modos son públicos lo decide la configuración del servidor: la app solo
 * sabe el ámbito del modo puesto, y es lo que explica.
 */

import { useId } from 'react';
import {
  ACTIVITY_MODES,
  type ActivityMode,
  type EventMap,
  type IEventBus,
} from '@proyecto-shiro/core';
import type { CompanionState } from '../../state/companion-reducer';
import { LOCAL_USER_ID } from '../../state/local-user';
import styles from './SetupScreen.module.css';

const MODE_COPY: Record<ActivityMode, { label: string; description: string }> = {
  none: { label: 'Nada especial', description: 'Shiro habla contigo como siempre.' },
  gaming: {
    label: 'Jugando',
    description: 'No empieza a hablar por su cuenta. Si le hablas, contesta.',
  },
  streaming: {
    label: 'En directo',
    description:
      'Para cuando te ve más gente. Tampoco empieza por su cuenta y, tal como viene configurada, lo que habléis es público: va a una memoria aparte.',
  },
};

export interface ActivitySectionProps {
  bus: IEventBus<EventMap>;
  connected: boolean;
  activity: CompanionState['activity'];
}

export function ActivitySection({ bus, connected, activity }: ActivitySectionProps): JSX.Element {
  const groupId = useId();
  const disabled = !connected || activity === null;

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Modo de actividad</h2>
      <p className={styles.notice}>
        Dile a Shiro qué estás haciendo. Mientras juegas o estás en directo no empieza a hablar por
        su cuenta.
      </p>

      <fieldset className={styles.initiativeOptions} disabled={disabled}>
        <legend className={styles.initiativeLegend}>Qué estás haciendo</legend>
        {ACTIVITY_MODES.map((mode) => {
          const { label, description } = MODE_COPY[mode];
          const labelId = `${groupId}-${mode}-label`;
          const descriptionId = `${groupId}-${mode}-description`;
          return (
            <label key={mode} className={styles.initiativeOption}>
              <input
                type="radio"
                name={groupId}
                value={mode}
                checked={activity?.mode === mode}
                aria-labelledby={labelId}
                aria-describedby={descriptionId}
                onChange={() => {
                  if (disabled) return;
                  void bus.emit('presence:set', {
                    action: 'activity',
                    activity: mode,
                    userId: LOCAL_USER_ID,
                  });
                }}
              />
              <span>
                <span id={labelId}>{label}</span>
                <span id={descriptionId} className={styles.initiativeDescription}>
                  {description}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>

      {connected && activity === null && (
        <p className={styles.degraded} role="status">
          Esperando al core-host…
        </p>
      )}
      {activity?.scope === 'public' && (
        <p className={styles.degraded} role="status">
          Ahora lo que habláis es público: va a una memoria aparte. Shiro no usa tu memoria privada
          ni tus apuntes, los recordatorios esperan y la memoria no se puede vaciar.
        </p>
      )}
    </div>
  );
}
