/**
 * Si hay alguien delante (ADR 0036, §4). El cliente cuenta de sí mismo tres
 * cosas con `presence:reported` y aquí se guarda lo último que dijo, para que
 * los turnos que empiece Shiro sepan si tiene a quién hablarle.
 *
 * Lo consultan las reglas de lo espontáneo, los disparos y los recordatorios.
 * No manda nada a los clientes.
 *
 * Fuera de la app solo mira una cosa, y solo si el arranque se la da: si el
 * equipo da al dueño por ausente porque lleva un rato sin tocarlo (ADR 0038
 * §5). Esa señal solo **quita** el «delante»: con la ventana oculta, que el
 * dueño esté tocando el equipo no lo pone delante.
 */
import type { EventMap, IEventBus, Logger } from '@proyecto-shiro/core';

export interface PresenceState {
  /** Hay al menos un cliente conectado. */
  connected: boolean;
  /** Conectado, con la ventana a la vista y sin que el equipo lo dé por ausente. */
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
 * Un mensaje del dueño cuenta como actividad durante este rato aunque no toque
 * el teclado ni el ratón: puede estar hablando con Shiro por voz.
 */
export const OWNER_SPOKE_GRACE_MS = 5 * 60_000;

/**
 * Sigue la presencia con los informes que llegan por el bus. Con dos clientes
 * no se garantiza nada: vale el último informe recibido, sea de quien sea.
 */
export function createPresenceTracker({
  bus,
  clientCount,
  away,
  logger,
  now = Date.now,
}: {
  bus: IEventBus<EventMap>;
  clientCount: () => number;
  /**
   * El equipo da al dueño por ausente: lleva un rato sin tocarlo (ADR 0038
   * §5). Sin ella, o si el sentido no tiene datos, nunca: una señal que falta
   * no da a nadie por ausente.
   */
  away?: () => boolean;
  logger: Logger;
  now?: () => number;
}): PresenceTracker {
  let visible = false;
  let muted = false;
  let composingSince: number | undefined;
  let ownerSpokeAt: number | undefined;
  let lastState: PresenceState = {
    connected: false,
    inFront: false,
    muted: false,
    composing: false,
  };

  // La presencia la consulta todo lo que hace hablar a Shiro: si la señal del
  // equipo falla, no puede romperla. Vale como si no hubiera señal.
  function awayByComputer(): boolean {
    try {
      return away?.() === true;
    } catch (err) {
      // Se consulta cada pocos segundos: el fallo solo va a depuración.
      logger.debug('falló la señal del equipo', { err });
      return false;
    }
  }

  function get(): PresenceState {
    // Sin clientes nada es verdad, diga lo que diga el último informe. La
    // desconexión y la caducidad se ven al consultar: no hay temporizadores.
    const connected = clientCount() > 0;
    // Con el reloj atrasado la resta sale negativa y el mensaje cuenta como
    // reciente: ante la duda, Shiro no da al dueño por ausente.
    const spokeRecently = ownerSpokeAt !== undefined && now() - ownerSpokeAt < OWNER_SPOKE_GRACE_MS;
    const state: PresenceState = {
      connected,
      inFront: connected && visible && (spokeRecently || !awayByComputer()),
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

  // Por el bus llega también lo que mande un cliente: sin forma, no cuenta.
  // Uno falso solo consigue que el equipo no dé al dueño por ausente un rato,
  // que es lo que pasaba antes de tener este sentido. Cuenta cualquier turno
  // de origen `user`, sin mirar su ámbito: hoy todos son del dueño.
  const unsubscribeTurns = bus.on('turn:accepted', (event) => {
    if (event?.origin === 'user') ownerSpokeAt = now();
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
    dispose() {
      unsubscribe();
      unsubscribeTurns();
    },
  };
}
