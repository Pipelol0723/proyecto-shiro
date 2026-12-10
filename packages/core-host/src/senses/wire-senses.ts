/**
 * Cuenta a la app cómo va cada sentido encendido (ADR 0038 §10), con
 * `sense:changed`: al cambiar su estado o sus datos y al conectar un cliente.
 *
 * Es solo para enseñarlo. El servidor no escucha este evento: lo que sabe de
 * un sentido se lo pregunta a `sense-hub.ts`, así que uno falso que mande un
 * cliente solo cambia lo que pinta una pantalla.
 *
 * Los datos viajan solo si el sentido es `local` (lo de una cuenta de fuera
 * espera al token del bus, P-40) y si no hay un modo público puesto: la
 * ventana puede estar saliendo en un directo.
 */
import type { EventMap, IEventBus, Logger } from '@proyecto-shiro/core';
import type { SenseHub, SenseReading } from './sense-hub.js';

export interface WireSensesOptions {
  bus: IEventBus<EventMap>;
  hub: Pick<SenseHub, 'all' | 'onChange'>;
  /** Mientras devuelva `true` (hay un modo público puesto), ningún evento lleva datos. */
  hidden?: () => boolean;
  userId: string;
  logger: Logger;
}

export interface SensesWiring {
  /** Emite `sense:changed` de cada sentido encendido. No lanza. */
  announce(): Promise<void>;
  dispose(): void;
}

export function wireSenses(options: WireSensesOptions): SensesWiring {
  const { bus, hub, userId } = options;
  const logger = options.logger.child({ module: 'Senses' });

  const report = async ({ id, source, status, facts }: SenseReading): Promise<void> => {
    try {
      const shown = source === 'local' && options.hidden?.() !== true ? facts : undefined;
      await bus.emit('sense:changed', {
        id,
        status,
        ...(shown !== undefined ? { facts: shown } : {}),
        userId,
      });
    } catch (err) {
      logger.warn('no se pudo anunciar el estado de un sentido', { id, err });
    }
  };

  const dispose = hub.onChange((reading) => {
    void report(reading);
  });

  return {
    async announce() {
      await Promise.all(hub.all().map(report));
    },
    dispose,
  };
}
