/**
 * El nivel de iniciativa en vigor (ADR 0036 §8 y §11): de dónde sale, cómo se
 * cambia y cómo se anuncia.
 *
 * Sale de lo elegido en la app, que se guarda; si nunca se eligió, del YAML.
 * Si lo guardado no se puede leer, este arranque va con la iniciativa apagada:
 * no se sabe si el dueño la apagó, así que no se empieza nada.
 *
 * Un cliente lo cambia con `initiative:set` y el servidor contesta a todos con
 * `initiative:changed`, que también sale al conectar un cliente. Cualquier
 * cliente del bus puede cambiarlo: es la misma frontera que el resto de
 * eventos (SEC-01), y lo que manda es un valor de una lista cerrada.
 */

import {
  isInitiativeLevel,
  type EventMap,
  type IEventBus,
  type InitiativeLevel,
  type Logger,
} from '@proyecto-shiro/core';
import type { InitiativeSettings, InitiativeStore } from '@proyecto-shiro/core/node';
import type { CapStatus } from '../usage/usage-meter.js';
import { regulate, type Regulation } from './regulator.js';

export interface WireInitiativeOptions {
  bus: IEventBus<EventMap>;
  settings: InitiativeSettings;
  /** Falta si no se pudo abrir. */
  store?: InitiativeStore;
  capStatus: () => CapStatus;
  userId: string;
  logger: Logger;
}

export interface Initiative {
  /** El nivel en vigor con el ajuste fino de la configuración. */
  regulation(): Regulation;
  /** Emite `initiative:changed` con el nivel vigente. No lanza. */
  announce(): Promise<void>;
  dispose(): void;
}

export function wireInitiative(options: WireInitiativeOptions): Initiative {
  const { bus, settings, store, capStatus, userId } = options;
  const logger = options.logger.child({ module: 'Initiative' });

  let level: InitiativeLevel = 'off';
  if (store === undefined) {
    logger.warn('la iniciativa arranca apagada: no se pudo abrir lo guardado');
  } else {
    try {
      level = store.getLevel() ?? settings.level;
    } catch (err) {
      logger.warn('la iniciativa arranca apagada: no se pudo leer el nivel guardado', { err });
    }
  }

  const announce = async (): Promise<void> => {
    try {
      await bus.emit('initiative:changed', {
        level,
        capReached: capStatus() === 'reached',
        userId,
      });
    } catch (err) {
      logger.warn('no se pudo anunciar el nivel de iniciativa', { err });
    }
  };

  // `initiative:set` lo manda un cliente: el tipo de lo que trae no está
  // garantizado.
  const dispose = bus.on('initiative:set', async (payload) => {
    const requested: unknown = payload.level;
    if (!isInitiativeLevel(requested)) {
      logger.warn('se ignora un initiative:set con un nivel que no existe');
      return;
    }

    level = requested;
    logger.info(`nivel de iniciativa: ${level}, a petición de un cliente`);
    if (store === undefined) {
      logger.warn('el nivel de iniciativa vale solo para este arranque: no hay dónde guardarlo');
    } else {
      try {
        store.setLevel(level);
      } catch (err) {
        logger.warn('el nivel de iniciativa vale solo para este arranque: no se pudo guardar', {
          err,
        });
      }
    }
    await announce();
  });

  return { regulation: () => regulate(level, settings), announce, dispose };
}
