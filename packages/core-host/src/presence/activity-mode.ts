/**
 * El modo de actividad del dueño (ADR 0035 §3) y el ámbito que da a los
 * turnos (ADR 0037 §6): de dónde sale, cómo se cambia y cómo se anuncia.
 *
 * El modo lo pone el dueño desde la app con `presence:set`, y el servidor
 * contesta a todos con `presence:changed`, que también sale al conectar un
 * cliente. Se guarda: si el servidor se reinicia en mitad de un directo, los
 * turnos siguen siendo públicos. Si lo guardado no se puede leer, este
 * arranque va en modo público: no se sabe si había uno puesto, y un directo
 * con la memoria privada a la vista es peor que una tarde sin ella.
 *
 * Al poner un modo público, el orden importa (ADR 0037 §6): desde ese
 * instante los turnos que se acepten son públicos; después se cortan los
 * privados que hubiera en cola o en marcha, y solo cuando han acabado se
 * confirma el modo. La app sustituye entonces lo que enseñaba.
 *
 * Dormir y despertar a Shiro (`sleep` y `wake`) llegan con AV-4: por ahora se
 * ignoran. Cualquier cliente del bus puede cambiar el modo: es la misma
 * frontera que el resto de eventos (SEC-01), y lo que manda es un valor de
 * una lista cerrada.
 */

import {
  isActivityMode,
  type ActivityMode,
  type EventMap,
  type IEventBus,
  type Logger,
  type MemoryScope,
} from '@proyecto-shiro/core';

/** Dónde se guarda el modo. `PresenceStore` lo cumple. */
export interface ActivityModeStore {
  getActivity(): ActivityMode | undefined;
  setActivity(mode: ActivityMode): void;
}

export interface ActivityModeOptions {
  bus: IEventBus<EventMap>;
  /** Los modos que hacen público un turno (`modules.memory.config.public.modes`). */
  publicModes: readonly ActivityMode[];
  /** Falta si no se pudo abrir. */
  store?: ActivityModeStore;
  /**
   * Corta los turnos privados en cola o en marcha y resuelve cuando han
   * acabado (`TurnQueue.cancelScope`).
   */
  cancelPrivateTurns: () => Promise<void>;
  /** Se llama cuando cambió el ámbito, después de anunciar el modo. */
  onScopeChanged?: (scope: MemoryScope) => void | Promise<void>;
  userId: string;
  logger: Logger;
}

export interface ActivityModeHandle {
  /** El modo puesto. */
  get(): ActivityMode;
  /** El ámbito de los turnos que se acepten ahora. */
  scope(): MemoryScope;
  /** Emite `presence:changed` con el modo vigente. No lanza. */
  announce(): Promise<void>;
  dispose(): void;
}

export function createActivityMode(options: ActivityModeOptions): ActivityModeHandle {
  const { bus, publicModes, store, cancelPrivateTurns, onScopeChanged, userId } = options;
  const logger = options.logger.child({ module: 'ActivityMode' });

  const scopeOf = (mode: ActivityMode): MemoryScope =>
    publicModes.includes(mode) ? 'public' : 'private';
  /** El modo con el que se arranca si no se sabe cuál había. */
  const failSafe = (): ActivityMode =>
    publicModes.includes('streaming') ? 'streaming' : (publicModes[0] ?? 'none');

  let mode: ActivityMode;
  if (store === undefined) {
    mode = failSafe();
    logger.warn(`no se pudo abrir el modo de actividad guardado: se arranca en «${mode}»`);
  } else {
    try {
      mode = store.getActivity() ?? 'none';
    } catch (err) {
      mode = failSafe();
      logger.warn(`no se pudo leer el modo de actividad guardado: se arranca en «${mode}»`, {
        err,
      });
    }
  }
  if (mode !== 'none') logger.info(`modo de actividad al arrancar: ${mode} (${scopeOf(mode)})`);

  const announceNow = async (): Promise<void> => {
    try {
      await bus.emit('presence:changed', {
        state: 'awake',
        activity: mode,
        reason: 'activity',
        scope: scopeOf(mode),
        userId,
      });
    } catch (err) {
      logger.warn('no se pudo anunciar el modo de actividad', { err });
    }
  };

  /** Cambios pedidos que aún no se han anunciado. */
  let applying = 0;
  // Con un cambio a medias lo anuncia el propio cambio al acabar. El anuncio
  // llega a todos los clientes: antes sería confirmar un modo público con un
  // turno privado todavía en marcha.
  const announce = async (): Promise<void> => {
    if (applying === 0) await announceNow();
  };

  const persist = (): void => {
    if (store === undefined) {
      logger.warn('el modo de actividad vale solo para este arranque: no hay dónde guardarlo');
      return;
    }
    try {
      store.setActivity(mode);
    } catch (err) {
      logger.warn('el modo de actividad vale solo para este arranque: no se pudo guardar', {
        err,
      });
    }
  };

  const apply = async (requested: ActivityMode): Promise<void> => {
    if (requested === mode) {
      // Se guarda igual: el modo de un arranque a prueba de fallos no lo
      // estaba, y tampoco el que no se pudo guardar al ponerlo.
      persist();
      await announceNow();
      return;
    }
    const before = scopeOf(mode);
    // Desde aquí, los turnos que se acepten llevan el ámbito nuevo.
    mode = requested;
    const after = scopeOf(mode);
    logger.info(`modo de actividad: ${mode} (${after}), a petición de un cliente`);
    persist();
    if (before === 'private' && after === 'public') {
      try {
        await cancelPrivateTurns();
      } catch (err) {
        // Los turnos nuevos ya son públicos: se confirma igual, y queda dicho.
        logger.error('no se pudo esperar a que acabaran los turnos privados', { err });
      }
    }
    await announceNow();
    if (before !== after) {
      try {
        await onScopeChanged?.(after);
      } catch (err) {
        logger.warn('falló lo que sigue a un cambio de ámbito', { err });
      }
    }
  };

  // Los cambios se aplican de uno en uno: el segundo espera a que el primero
  // haya cortado los turnos y se haya anunciado.
  let pending: Promise<void> = Promise.resolve();

  // `presence:set` lo manda un cliente: el tipo de lo que trae no está
  // garantizado.
  const dispose = bus.on('presence:set', (payload) => {
    const action: unknown = payload.action;
    if (action !== 'activity') {
      logger.debug('se ignora un presence:set que no es de actividad: dormir llega con AV-4');
      return;
    }
    const requested: unknown = payload.activity;
    if (!isActivityMode(requested)) {
      logger.warn('se ignora un presence:set con un modo que no existe');
      return;
    }
    applying += 1;
    pending = pending
      .then(() => apply(requested))
      .finally(() => {
        applying -= 1;
      });
    return pending;
  });

  return { get: () => mode, scope: () => scopeOf(mode), announce, dispose };
}
