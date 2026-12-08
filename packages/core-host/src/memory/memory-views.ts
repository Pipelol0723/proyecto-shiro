/**
 * Las dos vistas de la memoria (ADR 0037 §6).
 *
 * El código de un turno no recibe «la memoria» sino una vista, según su
 * ámbito. La privada guarda en el almacén privado y lee de los dos; la
 * pública solo conoce el almacén público. Están separadas por construcción:
 * la vista pública no tiene cómo leer un recuerdo privado, así que un filtro
 * olvidado no puede meterlo en un turno público.
 */

import type {
  IMemoryModule,
  Logger,
  MemoryEntry,
  MemoryScope,
  RecentOptions,
} from '@proyecto-shiro/core';

/** Lo que una vista necesita de un almacén. `MemoryManager` lo cumple. */
export interface MemoryStore {
  save(entry: MemoryEntry): Promise<void>;
  getRecent(userId: string, limit: number, options?: RecentOptions): Promise<MemoryEntry[]>;
  searchSemantic?(query: string, userId: string, limit: number): Promise<MemoryEntry[]>;
  /** Cuántos turnos guarda. Con cero, la vista privada no le pregunta nada. */
  countSince(since?: string): number;
}

/**
 * La memoria que recibe el código de un turno. Una vista lo cumple, y también
 * un módulo de memoria suelto, que cuenta como privado y sin almacén público.
 */
export type TurnMemory = Pick<IMemoryModule, 'save' | 'getRecent' | 'searchSemantic'> & {
  /** El ámbito de los turnos que usan esta memoria. Si falta, `private`. */
  readonly scope?: MemoryScope;
  /** Cuántos recuerdos parecidos del almacén público caben en un turno privado. */
  readonly publicSemanticLimit?: number;
};

export interface MemoryView extends TurnMemory {
  readonly scope: MemoryScope;
  readonly publicSemanticLimit: number;
  searchSemantic(query: string, userId: string, limit: number): Promise<MemoryEntry[]>;
}

export interface PrivateMemoryViewOptions {
  privateStore: MemoryStore;
  publicStore: MemoryStore;
  /** Cuántos recuerdos parecidos del almacén público entran en un turno privado. */
  publicSemanticLimit: number;
  /**
   * Cuánto se espera la búsqueda por parecido del almacén público. Tiene que
   * ser menos de lo que espera quien llama: si no, una búsqueda pública lenta
   * dejaría también sin los recuerdos privados.
   */
  publicTimeoutMs: number;
  logger: Logger;
}

function stamp(entries: readonly MemoryEntry[], scope: MemoryScope): MemoryEntry[] {
  return entries.map((entry) => ({ ...entry, scope }));
}

function time(entry: MemoryEntry): number {
  const at = Date.parse(entry.timestamp);
  return Number.isNaN(at) ? 0 : at;
}

/**
 * Resuelve `promise`, o `[]` si tarda más de `ms`, y entonces avisa con
 * `onTimeout`. El temporizador no queda vivo.
 */
function orEmptyAfter(
  promise: Promise<MemoryEntry[]>,
  ms: number,
  onTimeout: () => void,
): Promise<MemoryEntry[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve([]);
    }, ms);
    promise.then(
      (entries) => {
        clearTimeout(timer);
        resolve(entries);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * La vista de un turno privado: guarda en el almacén privado y lee de los
 * dos. Cada entrada que devuelve dice de qué almacén salió.
 */
export function createPrivateMemoryView(options: PrivateMemoryViewOptions): MemoryView {
  const { privateStore, publicStore, publicSemanticLimit, publicTimeoutMs } = options;
  const logger = options.logger.child({ module: 'memory-views' });

  /**
   * Lo público nunca tumba un turno privado: si el almacén está vacío no se
   * le pregunta, y si falla o tarda no aporta nada.
   */
  async function fromPublic(
    what: string,
    read: () => Promise<MemoryEntry[]>,
  ): Promise<MemoryEntry[]> {
    try {
      if (publicStore.countSince() === 0) return [];
      return stamp(await read(), 'public');
    } catch (err) {
      logger.warn(`no se pudo leer ${what} del almacén público: ${String(err)}`);
      return [];
    }
  }

  return {
    scope: 'private',
    publicSemanticLimit,

    save: (entry) => privateStore.save(entry),

    /** Los últimos `limit` entre los dos almacenes, por hora. */
    async getRecent(userId, limit, recentOptions) {
      const own = privateStore.getRecent(userId, limit, recentOptions);
      if (!(limit > 0)) return stamp(await own, 'private');
      const [ownEntries, publicEntries] = await Promise.all([
        own,
        fromPublic('lo reciente', () => publicStore.getRecent(userId, limit)),
      ]);
      // `sort` es estable: a igual hora, lo privado va antes y cada almacén
      // conserva su orden de guardado.
      const merged = [...stamp(ownEntries, 'private'), ...publicEntries].sort(
        (a, b) => time(a) - time(b),
      );
      return merged.length > limit ? merged.slice(merged.length - limit) : merged;
    },

    /**
     * Lo parecido se pide a cada almacén por separado: hasta `limit` del
     * privado y, aparte, lo del público. Va uno de más del público por si
     * alguno ya está entre lo reciente y quien llama lo descarta.
     */
    async searchSemantic(query, userId, limit) {
      const own = privateStore.searchSemantic?.(query, userId, limit) ?? Promise.resolve([]);
      const fromOther =
        publicSemanticLimit > 0
          ? fromPublic('lo parecido', () =>
              orEmptyAfter(
                publicStore.searchSemantic?.(query, userId, publicSemanticLimit + 1) ??
                  Promise.resolve([]),
                publicTimeoutMs,
                () => {
                  logger.warn(
                    `la búsqueda por parecido del almacén público superó ${String(publicTimeoutMs)} ms: va sin recuerdos públicos parecidos`,
                  );
                },
              ),
            )
          : Promise.resolve([]);
      const [ownEntries, publicEntries] = await Promise.all([own, fromOther]);
      return [...stamp(ownEntries, 'private'), ...publicEntries];
    },
  };
}

/**
 * La vista de un turno público: solo conoce el almacén público. No recibe el
 * privado, así que no puede leerlo ni escribir en él.
 */
export function createPublicMemoryView(options: { publicStore: MemoryStore }): MemoryView {
  const { publicStore } = options;
  return {
    scope: 'public',
    publicSemanticLimit: 0,
    save: (entry) => publicStore.save(entry),
    getRecent: async (userId, limit, recentOptions) =>
      stamp(await publicStore.getRecent(userId, limit, recentOptions), 'public'),
    searchSemantic: async (query, userId, limit) =>
      stamp((await publicStore.searchSemantic?.(query, userId, limit)) ?? [], 'public'),
  };
}
