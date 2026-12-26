/**
 * MemorySection — la opción del dueño de borrar memoria (P-11b).
 *
 * Tres alcances: lo de hoy, la última semana o todo. Al pulsar uno no se borra
 * nada: se pide el recuento al servidor y se enseña cuántos turnos serían. Solo
 * al confirmar se borra. El foco de la confirmación va a «Cancelar», como en
 * el permiso de las herramientas; Escape la cancela, y al cerrarse el foco
 * vuelve al botón que la abrió.
 */

import { useEffect, useRef } from 'react';
import type { EventMap, IEventBus, MemoryClearScope } from '@proyecto-shiro/core';
import { useMemoryClear, type MemoryClearProblem } from '../../health/useMemoryClear';
import styles from './SystemScreen.module.css';

const SCOPES: readonly { scope: MemoryClearScope; label: string }[] = [
  { scope: 'today', label: 'Borrar lo de hoy' },
  { scope: 'week', label: 'Borrar la última semana' },
  { scope: 'all', label: 'Borrar todo' },
];

/** Cómo se nombra cada alcance dentro de una frase. */
const SCOPE_PHRASE: Record<MemoryClearScope, string> = {
  today: 'de hoy',
  week: 'de los últimos siete días',
  all: 'de toda la conversación',
};

const PROBLEM_TEXT: Record<MemoryClearProblem, string> = {
  expired:
    'Pasaron más de dos minutos y la confirmación caducó. No se ha borrado nada: pídelo otra vez.',
  'unknown-token': 'La confirmación ya no valía. No se ha borrado nada: pídelo otra vez.',
  failed: 'No se pudo borrar. Puede haberse borrado una parte: mira el registro del core-host.',
  'public-mode':
    'Con un modo público puesto no se borra la memoria. Quita el modo y pídelo otra vez: no se ha borrado nada.',
  'no-answer': 'El core-host no contestó. No se ha borrado nada.',
  unconfirmed:
    'El core-host no confirmó el borrado: no se sabe si llegó a hacerse. Pide el recuento otra vez: dirá lo que queda.',
  offline: 'Sin conexión con el core-host. No se ha borrado nada.',
};

function turns(count: number): string {
  return count === 1 ? '1 turno' : `${String(count)} turnos`;
}

export interface MemorySectionProps {
  bus: IEventBus<EventMap>;
  connected: boolean;
}

export function MemorySection({ bus, connected }: MemorySectionProps): JSX.Element {
  const { state, ask, confirm, dismiss } = useMemoryClear(bus, connected);
  // El botón que abrió la confirmación: al cerrarse, el foco vuelve a él en
  // vez de perderse.
  const opener = useRef<HTMLButtonElement | null>(null);
  const open = state.step === 'counting' || state.step === 'confirm' || state.step === 'clearing';
  useEffect(() => {
    if (open) return;
    const active = document.activeElement;
    if (active === null || active === document.body) opener.current?.focus();
  }, [open]);
  const empty = state.step === 'confirm' && state.count === 0;
  // Mientras se cuenta, se confirma o se borra, no se puede pedir otro. Con un
  // recuento vacío no hay nada que confirmar: se puede pedir otro alcance.
  const busy =
    state.step === 'counting' || (state.step === 'confirm' && !empty) || state.step === 'clearing';

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Memoria</h2>
      <p className={styles.notice}>
        Shiro guarda todo lo que habláis y no borra nada por su cuenta. Aquí puedes borrar lo de
        hoy, lo de la última semana o todo.
      </p>

      <div className={styles.memoryActions}>
        {SCOPES.map(({ scope, label }) => (
          <button
            key={scope}
            type="button"
            className={styles.memoryButton}
            disabled={!connected || busy}
            onClick={(event) => {
              opener.current = event.currentTarget;
              ask(scope);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {state.step === 'counting' && (
        <p className={styles.degraded} role="status">
          Contando lo que se borraría…
        </p>
      )}

      {state.step === 'confirm' && !empty && (
        <div
          className={styles.memoryConfirm}
          role="alertdialog"
          aria-labelledby="memory-clear-title"
          aria-describedby="memory-clear-body"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            // Que no llegue al atajo global de Escape.
            event.stopPropagation();
            dismiss();
          }}
        >
          <p id="memory-clear-title" className={styles.memoryConfirmTitle}>
            Se van a borrar {turns(state.count)} {SCOPE_PHRASE[state.scope]}.
          </p>
          <p id="memory-clear-body" className={styles.degraded}>
            No se puede deshacer desde la app: Shiro dejará de recordarlo. Lo que digáis antes de
            confirmar también se borra. Las copias de seguridad que ya tengas conservan lo borrado.
          </p>
          <div className={styles.memoryActions}>
            {/* El foco va a lo que no borra. */}
            <button type="button" className={styles.memoryButton} onClick={dismiss} autoFocus>
              Cancelar
            </button>
            <button type="button" className={styles.memoryDanger} onClick={confirm}>
              Borrar {turns(state.count)}
            </button>
          </div>
        </div>
      )}

      {empty && (
        <p className={styles.degraded} role="status">
          No hay nada que borrar {SCOPE_PHRASE[state.scope]}.
        </p>
      )}

      {state.step === 'clearing' && (
        <p className={styles.degraded} role="status">
          Borrando {turns(state.count)}…
        </p>
      )}

      {state.step === 'done' && (
        <p className={styles.secretNote} role="status">
          Borrados {turns(state.deleted)}.
          {state.lettaPending &&
            ' Letta se pone al día por detrás, o en cuanto esté en marcha: no hace falta hacer nada.'}
        </p>
      )}

      {state.step === 'error' && (
        <p className={styles.secretError} role="alert">
          {PROBLEM_TEXT[state.problem]}
        </p>
      )}
    </div>
  );
}
