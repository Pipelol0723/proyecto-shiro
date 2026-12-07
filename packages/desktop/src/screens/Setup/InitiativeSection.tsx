/**
 * InitiativeSection — cuánto habla Shiro sin que le escriban (ADR 0036 §8).
 *
 * Cuatro niveles. La opción marcada es la que anunció el servidor: al elegir
 * otra se le pide (`initiative:set`) y la marca no cambia hasta que contesta
 * (`initiative:changed`). Así la app nunca enseña un nivel que el servidor
 * no tiene.
 *
 * Si los turnos propios llegaron a su tope de gasto del mes, lo dice: con el
 * tope alcanzado Shiro no habla por su cuenta, esté el nivel que esté.
 */

import { useId } from 'react';
import {
  INITIATIVE_LEVELS,
  type EventMap,
  type IEventBus,
  type InitiativeLevel,
} from '@proyecto-shiro/core';
import type { CompanionState } from '../../state/companion-reducer';
import { LOCAL_USER_ID } from '../../state/local-user';
import styles from './SetupScreen.module.css';

const LEVEL_COPY: Record<InitiativeLevel, { label: string; description: string }> = {
  off: { label: 'Apagada', description: 'No habla si no le hablas.' },
  low: {
    label: 'Poca',
    description: 'Te saluda al abrir la app. Como mucho, una vez cada tres horas.',
  },
  normal: {
    label: 'Normal',
    description:
      'Saluda, nota cuando vuelves y rompe algún silencio largo. Como mucho, una vez por hora.',
  },
  high: { label: 'Mucha', description: 'Lo mismo, hasta una vez cada veinte minutos.' },
};

export interface InitiativeSectionProps {
  bus: IEventBus<EventMap>;
  connected: boolean;
  initiative: CompanionState['initiative'];
}

export function InitiativeSection({
  bus,
  connected,
  initiative,
}: InitiativeSectionProps): JSX.Element {
  const groupId = useId();
  const disabled = !connected || initiative === null;

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Iniciativa</h2>
      <p className={styles.notice}>
        Cuánto habla Shiro sin que le escribas. Apagada, nunca empieza ella.
      </p>

      <fieldset className={styles.initiativeOptions} disabled={disabled}>
        <legend className={styles.initiativeLegend}>Nivel de iniciativa</legend>
        {INITIATIVE_LEVELS.map((level) => {
          const { label, description } = LEVEL_COPY[level];
          const labelId = `${groupId}-${level}-label`;
          const descriptionId = `${groupId}-${level}-description`;
          return (
            <label key={level} className={styles.initiativeOption}>
              <input
                type="radio"
                name={groupId}
                value={level}
                checked={initiative?.level === level}
                aria-labelledby={labelId}
                aria-describedby={descriptionId}
                onChange={() => {
                  if (disabled) return;
                  void bus.emit('initiative:set', { level, userId: LOCAL_USER_ID });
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

      {connected && initiative === null && (
        <p className={styles.degraded} role="status">
          Esperando al core-host…
        </p>
      )}
      {initiative?.capReached && (
        <p className={styles.degraded} role="status">
          Shiro llegó a su tope de gasto de este mes: no hablará por su cuenta hasta el mes que
          viene o hasta que subas el tope.
        </p>
      )}
      {/* Se quita con IN-5, cuando existan los disparos. */}
      <p className={styles.degraded}>
        De momento el ajuste solo se guarda: todavía no hay nada que la haga hablar sola.
      </p>
    </div>
  );
}
