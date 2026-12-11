/**
 * Los directos en el servidor (ADR 0039 §1, §2 y §12): cuándo se conecta el
 * canal del chat y qué se cuenta de él a la app.
 *
 * - **El canal solo está arrancado con un modo público puesto.** Sin directo
 *   no se abre ninguna conexión hacia fuera.
 * - **`live:changed`** sale al cambiar algo y al conectar un cliente. Dice si
 *   la faceta está encendida y cómo va el canal: su estado y cuántos mensajes
 *   le llegan por minuto. Es un recuento: en D-1 el canal no guarda el texto
 *   del chat, y por aquí no pasa.
 *
 * Es solo para enseñarlo. El servidor no escucha `live:changed`: uno falso
 * que mande un cliente solo cambia lo que pinta una pantalla.
 */
import type { EventMap, IEventBus, IPublicChannel, Logger } from '@proyecto-shiro/core';

/** Cada cuánto se mira el recuento del canal mientras está arrancado. */
const DEFAULT_POLL_MS = 5_000;

/**
 * Qué clase de error fue, sin su mensaje: lo que lanza un canal puede traer
 * algo de fuera, y del chat no va nada al registro (ADR 0039 §2).
 */
function kind(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

export interface WireLiveOptions {
  bus: IEventBus<EventMap>;
  /** Si la faceta está encendida en la configuración. */
  enabled: boolean;
  /**
   * Crea el canal del chat, si hay alguno encendido. Recibe a quién avisar
   * cuando cambie cómo le va. Crearlo no conecta con nadie.
   */
  createChannel?: (onChange: () => void) => IPublicChannel;
  /** Si hay un modo público puesto. */
  publicMode: () => boolean;
  userId: string;
  logger: Logger;
  pollMs?: number;
}

export interface LiveWiring {
  /** Emite `live:changed` con lo que hay ahora. No lanza. */
  announce(): Promise<void>;
  /** Arranca o para el canal según haya o no un modo público. No lanza. */
  sync(): void;
  /** Para el canal y deja de mirar. */
  dispose(): Promise<void>;
}

export function wireLive(options: WireLiveOptions): LiveWiring {
  const { bus, enabled, publicMode, userId } = options;
  const logger = options.logger.child({ module: 'Live' });
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  let lastSent: string | undefined;
  let running: AbortController | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  let channel: IPublicChannel | undefined;

  const report = async (always: boolean): Promise<void> => {
    try {
      const payload: Omit<EventMap['live:changed'], 'userId'> = { enabled };
      if (channel !== undefined) {
        const { state, messagesPerMinute } = channel.status();
        payload.channel = { id: channel.id, state, messagesPerMinute };
      }
      const sent = JSON.stringify(payload);
      if (!always && sent === lastSent) return;
      lastSent = sent;
      await bus.emit('live:changed', { ...payload, userId });
    } catch (err) {
      logger.warn('no se pudo anunciar cómo va el directo', { error: kind(err) });
    }
  };

  const changed = (): void => {
    if (!disposed) void report(false);
  };
  // Apagada la faceta no se crea el canal: no hay nada que arrancar.
  if (enabled) channel = options.createChannel?.(changed);

  const stop = async (): Promise<void> => {
    clearInterval(poll);
    poll = undefined;
    const controller = running;
    running = undefined;
    if (channel === undefined || controller === undefined) return;
    controller.abort(new Error('ya no hay directo'));
    try {
      await channel.stop();
    } catch (err) {
      logger.warn('no se pudo parar el canal del directo', { id: channel.id, error: kind(err) });
    }
  };

  const start = (target: IPublicChannel): void => {
    const controller = new AbortController();
    running = controller;
    // El recuento cambia sin que el canal avise: se mira cada poco.
    poll = setInterval(changed, pollMs);
    poll.unref();
    // Un canal que lanza en vez de rechazar tampoco tumba a quien llama.
    new Promise<void>((resolve) => {
      resolve(target.start(controller.signal));
    }).then(changed, (err: unknown) => {
      if (controller.signal.aborted) return;
      logger.warn('no se pudo arrancar el canal del directo', { id: target.id, error: kind(err) });
      // Se deja como parado: el próximo cambio de modo lo vuelve a intentar.
      if (running === controller) void stop().then(changed);
    });
  };

  return {
    announce: () => (disposed ? Promise.resolve() : report(true)),
    sync() {
      if (disposed || channel === undefined) return;
      const wanted = publicMode();
      if (wanted && running === undefined) start(channel);
      else if (!wanted && running !== undefined) void stop().then(changed);
    },
    async dispose() {
      disposed = true;
      await stop();
    },
  };
}
