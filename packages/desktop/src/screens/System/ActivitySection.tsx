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
 *
 * Con un modo público puesto, elegir otro pide antes una confirmación: salir
 * de lo público vuelve a enseñar la conversación privada, y eso no se hace
 * con un clic suelto. El foco va a «Cancelar», como al vaciar la memoria.
 */

import { useEffect, useId, useRef, useState } from 'react';
import {
  ACTIVITY_MODES,
  type ActivityMode,
  type EventMap,
  type IEventBus,
} from '@proyecto-shiro/core';
import type { CompanionState } from '../../state/companion-reducer';
import { LOCAL_USER_ID } from '../../state/local-user';
import styles from './SystemScreen.module.css';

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

/** El modo que espera un sí, y el anuncio del servidor con el que se preguntó. */
interface PendingLeave {
  mode: ActivityMode;
  asked: NonNullable<CompanionState['activity']>;
}

export function ActivitySection({ bus, connected, activity }: ActivitySectionProps): JSX.Element {
  const groupId = useId();
  const disabled = !connected || activity === null;
  const [pending, setPending] = useState<PendingLeave | null>(null);
  // La pregunta vale solo para el anuncio con el que se hizo y mientras hay
  // conexión: si el servidor anuncia otra cosa (otro cliente cambió el modo) o
  // la conexión se cae, se olvida y no vuelve sola.
  const asking = pending !== null && !disabled && pending.asked === activity ? pending : null;
  if (pending !== null && asking === null) setPending(null);
  const cancel = useRef<HTMLButtonElement | null>(null);
  // La opción que abrió la confirmación: al cerrarse, el foco vuelve a ella en
  // vez de perderse.
  const opener = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (asking !== null) {
      // El foco va a lo que no cambia nada, también al elegir otra opción con
      // la confirmación ya abierta.
      cancel.current?.focus();
      return;
    }
    const active = document.activeElement;
    if (active === null || active === document.body) opener.current?.focus();
  }, [asking]);

  const request = (mode: ActivityMode): void => {
    void bus.emit('presence:set', { action: 'activity', activity: mode, userId: LOCAL_USER_ID });
  };
  const titleId = `${groupId}-leave-title`;
  const bodyId = `${groupId}-leave-body`;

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
                onChange={(event) => {
                  if (disabled) return;
                  if (activity.scope === 'public') {
                    opener.current = event.currentTarget;
                    setPending({ mode, asked: activity });
                    return;
                  }
                  request(mode);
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

      {asking !== null && (
        <div
          className={styles.memoryConfirm}
          role="alertdialog"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            // Que no llegue al atajo global de Escape.
            event.stopPropagation();
            setPending(null);
          }}
        >
          <p id={titleId} className={styles.memoryConfirmTitle}>
            {asking.asked.mode
              ? `Vas a quitar «${MODE_COPY[asking.asked.mode].label}».`
              : 'Vas a quitar el modo público.'}
          </p>
          <p id={bodyId} className={styles.degraded}>
            Si el modo que pones no es público, tu conversación privada vuelve a la pantalla: quien
            te esté viendo la verá.
          </p>
          <div className={styles.memoryActions}>
            <button
              ref={cancel}
              type="button"
              className={styles.memoryButton}
              onClick={() => setPending(null)}
            >
              Cancelar
            </button>
            <button
              type="button"
              className={styles.memoryDanger}
              onClick={() => {
                setPending(null);
                request(asking.mode);
              }}
            >
              Cambiar a «{MODE_COPY[asking.mode].label}»
            </button>
          </div>
        </div>
      )}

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
