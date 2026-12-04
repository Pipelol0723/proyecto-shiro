/**
 * Si hay alguien delante (ADR 0036, §4). El cliente cuenta de sí mismo tres
 * cosas con `presence:reported` y aquí se guarda lo último que dijo, para que
 * los turnos que empiece Shiro sepan si tiene a quién hablarle.
 *
 * Todavía no lo consume nadie: lo usarán los pasos IN-4 e IN-5. No mira fuera
 * de la app ni manda nada a los clientes.
 */
import type { EventMap, IEventBus, Logger } from '@proyecto-shiro/core';

export interface PresenceState {
  /** Hay al menos un cliente conectado. */
  connected: boolean;
  /** Conectado y con la ventana a la vista. */
  inFront: boolean;
  /** El cliente tiene la voz silenciada. */
  muted: boolean;
  /** El dueño tiene un mensaje a medias, escrito o dictándose. */
  composing: boolean;
}

export interface PresenceTracker {
  /** El estado de ahora mismo. Si cambió desde la última consulta, lo anota en el log. */
  get(): PresenceState;
  /** Un cliente acaba de conectar: su informe todavía no ha llegado. */
  clientConnected(): void;
  dispose(): void;
}

/**
 * Un mensaje a medias deja de contar a los dos minutos: si el aviso de que se
 * borró se pierde, Shiro no puede quedarse callada para siempre.
 */
const COMPOSING_TIMEOUT_MS = 120_000;

/**
 * Sigue la presencia con los informes que llegan por el bus. Con dos clientes
 * no se garantiza nada: vale el último informe recibido, sea de quien sea.
 */
export function createPresenceTracker({
  bus,
  clientCount,
  logger,
  now = Date.now,
}: {
  bus: IEventBus<EventMap>;
  clientCount: () => number;
  logger: Logger;
  now?: () => number;
}): PresenceTracker {
  let visible = false;
  let muted = false;
  let composingSince: number | undefined;
  let lastState: PresenceState = {
    connected: false,
    inFront: false,
    muted: false,
    composing: false,
  };

  function get(): PresenceState {
    // Sin clientes nada es verdad, diga lo que diga el último informe. La
    // desconexión y la caducidad se ven al consultar: no hay temporizadores.
    const connected = clientCount() > 0;
    const state: PresenceState = {
      connected,
      inFront: connected && visible,
      muted: connected && muted,
      composing:
        connected && composingSince !== undefined && now() - composingSince < COMPOSING_TIMEOUT_MS,
    };
    if (
      state.connected !== lastState.connected ||
      state.inFront !== lastState.inFront ||
      state.muted !== lastState.muted ||
      state.composing !== lastState.composing
    ) {
      lastState = { ...state };
      logger.debug('cambió la presencia', lastState);
    }
    return state;
  }

  // El informe llega de un cliente y puede traer cualquier cosa: uno a medias
  // se descarta entero, sin tocar lo que ya se sabía.
  const unsubscribe = bus.on('presence:reported', (report) => {
    if (
      typeof report?.visible !== 'boolean' ||
      typeof report.muted !== 'boolean' ||
      typeof report.composing !== 'boolean'
    ) {
      logger.warn('informe de presencia inválido');
      return;
    }
    visible = report.visible;
    muted = report.muted;
    // Conserva el inicio incluso tras caducar para que un informe repetido no reactive la espera.
    composingSince = report.composing ? (composingSince ?? now()) : undefined;
    get();
  });

  return {
    get,
    clientConnected() {
      // Hasta que el recién llegado informe: conectado, no delante, sin silenciar.
      visible = false;
      muted = false;
      composingSince = undefined;
      get();
    },
    dispose: unsubscribe,
  };
}
