/**
 * useMemoryClear — pide al core-host que borre memoria, en dos pasos (P-11b).
 *
 * 1. `ask(scope)` manda `memory:clear-preview`. No borra nada: el servidor
 *    contesta con cuántos turnos serían y una ficha (`memory:clear-previewed`).
 * 2. `confirm()` manda `memory:clear` con esa ficha, y solo entonces se borra.
 *
 * El periodo lo fija el servidor con su reloj; aquí solo se elige el alcance.
 * Ver la nota 2026-11-28 (2) del ADR 0017.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  EventMap,
  IEventBus,
  MemoryClearRejection,
  MemoryClearScope,
} from '@proyecto-shiro/core';

/** El cliente firma así sus eventos, como en la conversación. */
const LOCAL_USER_ID = 'me';

/** Cuánto se espera el recuento. Es una consulta local: llega en milisegundos. */
export const MEMORY_COUNT_TIMEOUT_MS = 5_000;

/**
 * Cuánto se espera la confirmación del borrado. El servidor contesta en cuanto
 * borra en local, sin esperar a Letta: si tarda más que esto, algo ha fallado.
 */
export const MEMORY_CLEAR_TIMEOUT_MS = 15_000;

/**
 * Por qué no salió: lo que dice el servidor, que no contestó al recuento
 * (`no-answer`), que no confirmó el borrado (`unconfirmed`) o que se cayó la
 * conexión antes de confirmarse (`offline`).
 */
export type MemoryClearProblem = MemoryClearRejection | 'no-answer' | 'unconfirmed' | 'offline';

export type MemoryClearState =
  | { step: 'idle' }
  /** Se pidió el recuento y aún no ha llegado. */
  | { step: 'counting'; scope: MemoryClearScope }
  /** Llegó el recuento: falta que el dueño confirme. */
  | { step: 'confirm'; scope: MemoryClearScope; count: number; token: string }
  /** Confirmado: el servidor está borrando. */
  | { step: 'clearing'; scope: MemoryClearScope; count: number }
  | { step: 'done'; scope: MemoryClearScope; deleted: number; lettaPending: boolean }
  | { step: 'error'; problem: MemoryClearProblem };

export interface UseMemoryClearResult {
  state: MemoryClearState;
  /** Pide el recuento de un alcance. */
  ask: (scope: MemoryClearScope) => void;
  /** Confirma el recuento que se está enseñando. */
  confirm: () => void;
  /** Cierra la confirmación, o el aviso de resultado. */
  dismiss: () => void;
}

export function useMemoryClear(bus: IEventBus<EventMap>, connected: boolean): UseMemoryClearResult {
  const [state, setState] = useState<MemoryClearState>({ step: 'idle' });
  // Los manejadores del bus se suscriben una vez: leen el estado de aquí.
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const offPreviewed = bus.on('memory:clear-previewed', (p) => {
      const current = stateRef.current;
      // Solo vale el recuento que se está esperando, y del alcance pedido.
      if (current.step !== 'counting' || p.scope !== current.scope) return;
      setState({ step: 'confirm', scope: p.scope, count: p.count, token: p.token });
    });
    const offCleared = bus.on('memory:cleared', (p) => {
      // Un borrado que pidió otro cliente no es de esta pantalla. El que se
      // dio por no confirmado sí: la confirmación llegó tarde.
      const current = stateRef.current;
      const waiting =
        current.step === 'clearing' ||
        (current.step === 'error' && current.problem === 'unconfirmed');
      if (!waiting) return;
      setState({
        step: 'done',
        scope: p.scope,
        deleted: p.deleted,
        lettaPending: p.lettaPending,
      });
    });
    const offRejected = bus.on('memory:clear-rejected', (p) => {
      if (stateRef.current.step !== 'clearing') return;
      setState({ step: 'error', problem: p.reason });
    });
    return () => {
      offPreviewed();
      offCleared();
      offRejected();
    };
  }, [bus]);

  // Las dos respuestas llegan enseguida: si no, no van a llegar. Sin el
  // recuento no se ha borrado nada; sin la confirmación, no se sabe.
  useEffect(() => {
    const waiting = state.step;
    if (waiting !== 'counting' && waiting !== 'clearing') return undefined;
    const problem = waiting === 'counting' ? 'no-answer' : 'unconfirmed';
    const timeout = waiting === 'counting' ? MEMORY_COUNT_TIMEOUT_MS : MEMORY_CLEAR_TIMEOUT_MS;
    const timer = setTimeout(() => {
      setState((current) => (current.step === waiting ? { step: 'error', problem } : current));
    }, timeout);
    return () => {
      clearTimeout(timer);
    };
  }, [state.step]);

  // Sin conexión, la respuesta que se espera no va a llegar.
  useEffect(() => {
    if (connected) return;
    setState((current) =>
      current.step === 'counting' || current.step === 'clearing'
        ? { step: 'error', problem: 'offline' }
        : current,
    );
  }, [connected]);

  const ask = useCallback(
    (scope: MemoryClearScope) => {
      if (!connected) {
        setState({ step: 'error', problem: 'offline' });
        return;
      }
      setState({ step: 'counting', scope });
      void bus.emit('memory:clear-preview', { scope, userId: LOCAL_USER_ID });
    },
    [bus, connected],
  );

  const confirm = useCallback(() => {
    const current = stateRef.current;
    if (current.step !== 'confirm') return;
    if (!connected) {
      setState({ step: 'error', problem: 'offline' });
      return;
    }
    setState({ step: 'clearing', scope: current.scope, count: current.count });
    void bus.emit('memory:clear', { token: current.token, userId: LOCAL_USER_ID });
  }, [bus, connected]);

  const dismiss = useCallback(() => {
    setState({ step: 'idle' });
  }, []);

  return { state, ask, confirm, dismiss };
}
