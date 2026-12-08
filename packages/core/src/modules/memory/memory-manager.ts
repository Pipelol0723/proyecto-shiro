/**
 * MemoryManager — orquestador del WAL (LocalMemory) + Letta canónico.
 *
 * Implementa `IMemoryModule` y delega:
 *
 * - **save**: escribe primero a SQLite (síncrono, sub-ms, fail-safe) y
 *   acto seguido intenta empujar a Letta. Si Letta confirma, marca la
 *   fila local como sincronizada. Si Letta falla o está caído, la fila
 *   se queda con `synced_at = NULL` y el drainer la reintentará cuando
 *   Letta vuelva.
 *
 * - **getRecent**: sale de SQLite (enmienda del 2026-11-19 del ADR 0017).
 *   Es local e inmediato, ve también lo que aún no se ha sincronizado y
 *   funciona con Letta apagado. No separa por usuario: la memoria es de un
 *   solo dueño, como en Letta (un agente).
 *
 * - **searchSemantic**: delega en Letta. Si Letta está caído según el
 *   último healthcheck, devuelve `[]` rápido (sin pagar el timeout) y se
 *   loguea. El turno sigue con el historial reciente, sin los recuerdos
 *   parecidos.
 *
 * - **clear**: borra en local al momento, todo o desde un instante, y deja
 *   anotado que hay que rehacer Letta: se vacía y se vuelve a llenar con lo
 *   que queda en local (ver `clear`).
 *
 * El drainer corre en un `setInterval` (default cada 5s):
 *
 *   1. Ping a Letta. Detecta transiciones up↔down y loguea.
 *   2. Si Letta down, salta (las nuevas entradas se acumulan en local).
 *   3. Si Letta up y hay pendientes, las empuja en orden cronológico
 *      hasta un `batch_size`. Si una falla, marca Letta como down y
 *      corta el ciclo (siguiente ciclo reintentará).
 *
 * Ver ADR 0017 sección "MemoryManager con write-ahead log".
 */

import { z } from 'zod';
import type {
  ClearOptions,
  IMemoryModule,
  MemoryEntry,
  MemoryQuery,
  RecentOptions,
} from '../../interfaces/IMemoryModule.js';
import type { Logger } from '../../core/logger.js';
import type { ModuleDeps } from '../../core/module-loader.js';
import { LettaMemory, LettaMemoryConfigSchema } from './letta-memory.js';
import { LocalMemory } from './local-memory.js';
import type { NoteStore } from './note-store.js';

/** Clave del WAL (tabla `meta`) donde se persiste el agente auto-provisionado. */
const META_AGENT_ID = 'letta_agent_id';

/**
 * Clave de `meta` que dice que hay un borrado del dueño sin aplicar en Letta.
 * El valor cambia con cada petición: así, quien lo está aplicando sabe si ha
 * llegado otra mientras tanto.
 */
const META_PENDING_CLEAR = 'pending_clear';

/**
 * Un instante completo: fecha, hora y zona. Una fecha a secas sería medianoche
 * en UTC, y una hora sin zona depende de dónde se lea: se borraría de más o de
 * menos.
 */
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * La misma fecha en el formato en que se guardan los turnos (ISO, UTC). Lanza
 * si no es un instante completo o si la fecha no existe: `Date` correría un
 * 30 de febrero al 2 de marzo en vez de rechazarlo.
 */
function normalizeInstant(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const match = INSTANT.exec(value);
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = (match ?? [])
    .slice(1)
    .map((part) => (part === undefined ? 0 : Number(part)));
  const calendar = new Date(Date.UTC(year, month - 1, day));
  const exists =
    match !== null &&
    calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() === month - 1 &&
    calendar.getUTCDate() === day &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59;
  const time = exists ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) {
    throw new MemoryManagerError(
      `«${value}» no es un instante con fecha, hora y zona: no se borra nada`,
    );
  }
  return new Date(time).toISOString();
}

/** `true` si en esa memoria hay un borrado del dueño sin aplicar en Letta. */
export function hasPendingClear(local: LocalMemory): boolean {
  const mark = local.getMeta(META_PENDING_CLEAR);
  return mark !== undefined && mark !== '';
}

/**
 * Cómo está el envío a Letta: cuántos turnos hay, cuántos faltan por enviar y
 * qué agente está anotado. No cambia nada.
 */
export function inspectLettaSync(local: LocalMemory): {
  total: number;
  pending: number;
  agentId: string | undefined;
} {
  const agentId = local.getMeta(META_AGENT_ID);
  return {
    total: local.stats().turns,
    pending: local.pendingCount(),
    agentId: agentId === '' ? undefined : agentId,
  };
}

/**
 * Prepara la memoria local para volver a llenar Letta desde cero (R-330): deja
 * todos los turnos pendientes de enviar y olvida el agente anotado. En el
 * siguiente arranque, el manager crea un agente nuevo y el drainer reenvía los
 * turnos, por lotes.
 *
 * Hace falta porque los turnos ya enviados no se reenvían solos: si Letta se
 * cambia por otro o se restaura vacío, el agente nuevo se queda sin ellos.
 * Con un `agent_id` fijo en la configuración no se crea ningún agente: los
 * turnos se reenvían a ese.
 */
export function reindexFromLocal(local: LocalMemory): {
  total: number;
  resent: number;
  agentId: string | undefined;
} {
  // Con un borrado sin aplicar, el agente que se olvidaría conserva lo que
  // el dueño borró, y ya nadie lo vaciaría.
  if (hasPendingClear(local)) {
    throw new MemoryManagerError(
      'hay un borrado sin aplicar en Letta: arranca Shiro con Letta en marcha para que se aplique y reindexa después',
    );
  }
  const { turns, previous } = local.resetSync(META_AGENT_ID);
  return {
    total: local.stats().turns,
    resent: turns,
    agentId: previous === '' ? undefined : previous,
  };
}

// ─── Schema de config ─────────────────────────────────────────────────

export const MemoryManagerConfigSchema = z.object({
  /**
   * Identificador del usuario. Hoy solo se usa un valor constante
   * (`'default'`); ver ADR 0017 sobre multi-user futuro.
   */
  user_id: z.string().min(1).default('default'),

  /** Configuración del cliente Letta (almacén canónico). */
  letta: LettaMemoryConfigSchema,

  /** Configuración del WAL local (SQLite). */
  local: z
    .object({
      db_path: z.string().min(1).default('./data/memory.db'),
    })
    .default({ db_path: './data/memory.db' }),

  /** Configuración del drainer en background. */
  drainer: z
    .object({
      interval_ms: z.number().int().positive().default(5_000),
      batch_size: z.number().int().positive().default(100),
    })
    .default({ interval_ms: 5_000, batch_size: 100 }),

  /**
   * Parámetros que el pipeline conversacional usa al leer contexto
   * (ver ADR 0017). Los consume `wireConversationFlow` vía el getter
   * `getPipelineConfig()` del manager.
   *
   * `snapshot_limit` lo consume el bootstrap al pedir el snapshot que
   * se manda al cliente cuando se conecta (evento `memory:snapshot`).
   */
  pipeline: z
    .object({
      recent_limit: z.number().int().nonnegative().default(5),
      semantic_limit: z.number().int().nonnegative().default(3),
      timeout_ms: z.number().int().positive().default(1_500),
      snapshot_limit: z.number().int().nonnegative().default(20),
    })
    .default({
      recent_limit: 5,
      semantic_limit: 3,
      timeout_ms: 1_500,
      snapshot_limit: 20,
    }),
});

export type MemoryManagerConfig = z.infer<typeof MemoryManagerConfigSchema>;

// ─── Errores ──────────────────────────────────────────────────────────

export class MemoryManagerError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'MemoryManagerError';
  }
}

// ─── Opciones de DI (testing) ─────────────────────────────────────────

export interface MemoryManagerBackends {
  /** LocalMemory pre-construido (típicamente para tests con `:memory:`). */
  local?: LocalMemory;
  /** LettaMemory pre-construido (típicamente con `fetch` mockeado). */
  letta?: LettaMemory;
}

// ─── Implementación ───────────────────────────────────────────────────

export class MemoryManager implements IMemoryModule {
  readonly id: string;
  private readonly config: MemoryManagerConfig;
  private readonly logger: Logger;
  private readonly letta: LettaMemory;
  private readonly local: LocalMemory;

  /**
   * Cache del estado usable de Letta = servidor sano **y** agente listo.
   * Lo actualiza el drainer y los reads.
   */
  private lettaUp = false;
  /** El agente Letta está resuelto/provisionado y listo para reads/saves. */
  private agentReady = false;
  private drainerTimer: ReturnType<typeof setInterval> | undefined;
  private drainerInFlight = false;
  private stopped = false;
  /** `start()` está en marcha: su primer paso espera a Letta. */
  private starting = false;
  /** Envíos a Letta en curso: un turno suelto o un ciclo entero del drainer. */
  private readonly inFlight = new Set<Promise<void>>();
  /**
   * Solo los turnos sueltos que `save` está enviando. Quien vacía Letta
   * espera a estos y no a `inFlight`, que incluye el ciclo del drainer: si
   * es el drainer quien vacía, se esperaría a sí mismo.
   */
  private readonly pushes = new Set<Promise<void>>();
  /** Sube con cada borrado: un drenado en curso sabe así que lo que leyó ya no vale. */
  private clearGeneration = 0;
  /** La aplicación en curso de un borrado en Letta, si hay una: nunca dos a la vez. */
  private applying: Promise<boolean> | undefined;

  constructor(rawConfig: unknown, deps: ModuleDeps, backends: MemoryManagerBackends = {}) {
    const parsed = MemoryManagerConfigSchema.safeParse(rawConfig);
    if (!parsed.success) {
      throw new MemoryManagerError(
        `MemoryManager: config inválida — ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      );
    }
    this.config = parsed.data;
    this.logger = deps.logger.child({ module: 'MemoryManager' });

    this.local = backends.local ?? new LocalMemory({ dbPath: this.config.local.db_path });
    this.letta = backends.letta ?? new LettaMemory(this.config.letta, deps);

    this.id = `memory:manager:${this.config.user_id}`;
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────

  /**
   * Arranca el drainer. Llamar tras `orchestrator.init()`. Hace un
   * primer ping para conocer el estado inicial de Letta.
   */
  async start(): Promise<void> {
    if (this.stopped) {
      throw new MemoryManagerError('start() llamado tras stop()');
    }
    // `starting` cubre el rato en que el temporizador aún no existe porque
    // se está esperando a Letta: sin él, dos arranques seguidos dejaban dos
    // drenados y uno ya no se podía parar.
    if (this.drainerTimer !== undefined || this.starting) {
      this.logger.warn('start() llamado dos veces, ignorando segunda llamada');
      return;
    }
    this.starting = true;
    try {
      await this.startDrainer();
    } finally {
      this.starting = false;
    }
  }

  private async startDrainer(): Promise<void> {
    const { turns, bytes } = this.local.stats();
    this.logger.info(
      `memoria local: ${String(turns)} turnos, ${(bytes / 1_000_000).toFixed(1)} MB ` +
        `(esquema v${String(this.local.schemaVersion())})`,
    );
    await this.checkLetta();
    // Quien arranca ya no espera a este ping: puede haber parado mientras
    // tanto. Entonces no hay nada que drenar ni base abierta que consultar.
    if (this.stopped) return;
    if (!this.lettaUp) {
      const pending = this.local.pendingCount();
      this.logger.warn(
        `Letta no usable al arrancar (servidor caído o agente sin provisionar) — ` +
          `${String(pending)} entradas pendientes en el WAL local. El drainer reintentará ` +
          `cada ${String(this.config.drainer.interval_ms)}ms y provisionará el agente en ` +
          `cuanto Letta responda. Los turnos no se pierden mientras tanto.`,
      );
    }
    this.drainerTimer = setInterval(() => {
      this.runDrainerCycle().catch((err: unknown) => {
        this.logger.warn(`drainer ciclo lanzó inesperadamente: ${String(err)}`);
      });
    }, this.config.drainer.interval_ms);
    this.logger.info(
      `drainer arrancado (interval=${this.config.drainer.interval_ms}ms, batch=${this.config.drainer.batch_size})`,
    );
  }

  /** Para el drainer y cierra el WAL local. Idempotente. */
  stop(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.stopped = true;
    if (this.drainerTimer !== undefined) {
      clearInterval(this.drainerTimer);
      this.drainerTimer = undefined;
    }
    this.local.close();
    this.logger.info('memory manager apagado');
    return Promise.resolve();
  }

  // ─── IMemoryModule ──────────────────────────────────────────────────

  async save(entry: MemoryEntry): Promise<void> {
    // 1. SQLite: síncrono, sub-ms, garantiza no-pérdida.
    this.local.save(entry);

    // 2. Push inmediato a Letta si está vivo. Si falla, queda en el WAL
    //    para que el drainer lo recupere — sin ruido. Con un borrado sin
    //    aplicar tampoco se envía: el borrado lo borraría en Letta y aquí
    //    constaría como enviado. Lo envía el drainer, después del borrado.
    if (!this.lettaUp || this.clearPending()) return;
    const push = this.letta.save(entry);
    this.inFlight.add(push);
    this.pushes.add(push);
    try {
      await push;
      this.local.markSynced(entry.id);
    } catch (err) {
      // No marcamos Letta como caída: un push lento (cold-start de embeddings)
      // no significa servidor abajo. La entrada queda pendiente y el drainer la
      // reintenta; el estado up/down lo decide el ping periódico (checkLetta).
      this.logger.warn(`push inmediato a Letta falló (entry ${entry.id}): ${String(err)}`);
    } finally {
      this.inFlight.delete(push);
      this.pushes.delete(push);
    }
  }

  getRecent(_userId: string, limit: number, options?: RecentOptions): Promise<MemoryEntry[]> {
    // De SQLite, no de Letta: está siempre disponible y ve los turnos que aún
    // no se han sincronizado. Antes, con Letta apagado, Shiro no recordaba ni
    // lo dicho un minuto antes (R-072).
    //
    // El `userId` no filtra. La memoria es de un solo dueño: el cliente habla
    // como «me», el servidor guarda lo suyo (y pide el historial al conectar)
    // con el `user_id` de la config, y todo es la misma conversación. Letta
    // tampoco los separaba (`LettaMemory.getRecent` lista el agente entero).
    // Separar por cliente llegará con el `clientId` del ADR 0026.
    try {
      return Promise.resolve(this.local.getRecentAnyUser(limit, options));
    } catch (err) {
      this.logger.warn(`getRecent: la memoria local falló — devolviendo []. ${String(err)}`);
      return Promise.resolve([]);
    }
  }

  query(filter: MemoryQuery): Promise<MemoryEntry[]> {
    // De SQLite, como `getRecent`, y sin separar por usuario por lo mismo.
    // A diferencia de `getRecent`, un fallo no se convierte en una lista
    // vacía: quien filtra (el repaso de los apuntes, ADR 0037 §3) tiene que
    // distinguir «no hay nada» de «no se pudo leer».
    try {
      return Promise.resolve(this.local.query(filter));
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  async searchSemantic(query: string, userId: string, limit: number): Promise<MemoryEntry[]> {
    if (!this.lettaUp) {
      this.logger.debug('searchSemantic: Letta down, devolviendo []');
      return [];
    }
    try {
      return await this.letta.searchSemantic(query, userId, limit);
    } catch (err) {
      this.logger.warn(`searchSemantic: Letta falló — devolviendo []. ${String(err)}`);
      return [];
    }
  }

  /**
   * Borra la conversación: entera, o desde `since`. Es la opción de borrar
   * del dueño (ADR 0017, notas del 2026-11-19 y del 2026-11-28).
   *
   * En local borra siempre y al momento, sin separar por usuario: la memoria
   * es de un solo dueño (ver `getRecent`), y borrando solo los turnos de
   * `userId` se quedaría lo que dijo el cliente, que guarda con otro id.
   *
   * En Letta no se borra por partes: se vacía y se vuelve a enviar lo que
   * queda en local, que es de donde sale todo lo que hay allí. Así no depende
   * de con qué fecha ni en qué orden devuelve Letta sus recuerdos. Se anota
   * primero y se aplica después: ahora mismo si Letta responde, o en el
   * drainer cuando vuelva. Mientras está anotado no se envía nada a Letta.
   */
  async clear(_userId: string, options: ClearOptions = {}): Promise<void> {
    await this.clearLocal(options).applied;
  }

  /**
   * Lo mismo que `clear`, sin esperar a Letta. Borra en local antes de
   * volver y dice cuántos turnos fueron; `applied` acaba cuando Letta está
   * al día, o cuando se ve que no se puede ahora y queda para el drainer.
   * `applied` no rechaza. Lanza al momento si `since` no vale, sin borrar.
   */
  clearLocal(options: ClearOptions = {}): { deleted: number; applied: Promise<void> } {
    const since = normalizeInstant(options.since);

    const deleted = since === undefined ? this.local.clearAll() : this.local.clearSince(since);
    this.logger.info(
      `borrados ${String(deleted)} turnos de la memoria local (${since === undefined ? 'todo' : `desde ${since}`})`,
    );

    // La marca lleva un valor nuevo cada vez: si ya se estaba aplicando un
    // borrado anterior, quien lo aplica ve que ha cambiado y repite.
    this.clearGeneration += 1;
    this.local.setMeta(
      META_PENDING_CLEAR,
      `${new Date().toISOString()}#${String(this.clearGeneration)}`,
    );

    return { deleted, applied: this.settleClear() };
  }

  /** Espera a lo que iba de camino y aplica el borrado en Letta, si responde. */
  private async settleClear(): Promise<void> {
    // Un drenado en curso se corta solo (`clearGeneration`); se espera a que
    // acabe para no vaciar Letta con un envío suyo a medias.
    await Promise.allSettled([...this.inFlight]);
    if (this.stopped) return;
    if (this.lettaUp) await this.applyPendingClear();
  }

  /** Cuántos turnos borraría `clear` con ese `since` (o sin él). No borra. */
  countSince(since?: string): number {
    return this.local.countSince(normalizeInstant(since));
  }

  /**
   * `true` si hay un borrado del dueño que aún no se ha aplicado en Letta.
   * Cualquier marca cuenta, también una que no se entienda: aplicarla es
   * vaciar Letta y reenviar lo que hay en local, que no pierde nada.
   */
  clearPending(): boolean {
    return hasPendingClear(this.local);
  }

  /**
   * Aplica en Letta el borrado anotado. `true` si no queda ninguno por
   * aplicar. Nunca hay dos aplicaciones a la vez: quien llega mientras hay una
   * en curso espera a esa, que repite si la marca ha cambiado.
   */
  private applyPendingClear(): Promise<boolean> {
    this.applying ??= this.applyClearLoop().finally(() => {
      this.applying = undefined;
    });
    return this.applying;
  }

  private async applyClearLoop(): Promise<boolean> {
    try {
      // Se repite mientras llegue otro borrado durante la aplicación.
      while (!this.stopped) {
        const mark = this.local.getMeta(META_PENDING_CLEAR);
        if (mark === undefined || mark === '') return true;

        // Lo que ya iba camino de Letta tiene que llegar antes de vaciarla:
        // si llegara después, se quedaría allí. Vale también cuando quien
        // aplica es el drainer, que no pasa por `clearLocal`.
        await Promise.allSettled([...this.pushes]);
        if (this.stopped) return false;

        await this.letta.clear(this.config.user_id);
        if (this.stopped) return false;

        // Letta está vacía: todo lo que queda en local hay que enviarlo otra
        // vez. Va antes de quitar la marca: si el proceso muere aquí, al
        // arrancar se repite entero.
        const resend = this.local.markAllUnsynced();
        // La marca solo se quita si sigue siendo la que se leyó. Si cambió,
        // en local se ha borrado algo más: otra vuelta.
        if (this.local.deleteMetaIfEquals(META_PENDING_CLEAR, mark)) {
          this.logger.info(
            `Letta vaciada por un borrado del dueño; ${String(resend)} turnos se vuelven a enviar`,
          );
          return true;
        }
      }
      return false;
    } catch (err) {
      this.logger.warn(`el borrado sigue sin aplicar en Letta: ${String(err)}`);
      return false;
    }
  }

  /**
   * Archivo de la memoria local (SQLite). Al lado se anota la última copia de
   * seguridad; el `core-host` lo lee de ahí para el informe de salud.
   */
  getLocalDbPath(): string {
    return this.config.local.db_path;
  }

  /**
   * El agente de Letta de este almacén: el de la configuración o, si no hay,
   * el que se guardó al crearlo. `undefined` si aún no se creó ninguno. Sirve
   * para comprobar que dos almacenes no comparten agente (ADR 0037 §6).
   */
  getAgentId(): string | undefined {
    if (this.config.letta.agent_id !== '') return this.config.letta.agent_id;
    const stored = this.local.getMeta(META_AGENT_ID);
    return stored === undefined || stored === '' ? undefined : stored;
  }

  /** Los apuntes del almacén local (ADR 0037 §2). */
  get notes(): NoteStore {
    return this.local.notes;
  }

  /**
   * Devuelve los parámetros que el pipeline conversacional necesita
   * para construir el contexto del LLM en cada turno (límite de turnos
   * recientes, límite semántico y timeout). El bootstrap los lee de
   * aquí y los pasa a `wireConversationFlow`.
   */
  getPipelineConfig(): {
    recentLimit: number;
    semanticLimit: number;
    timeoutMs: number;
    snapshotLimit: number;
  } {
    return {
      recentLimit: this.config.pipeline.recent_limit,
      semanticLimit: this.config.pipeline.semantic_limit,
      timeoutMs: this.config.pipeline.timeout_ms,
      snapshotLimit: this.config.pipeline.snapshot_limit,
    };
  }

  // ─── Testing helpers ────────────────────────────────────────────────

  /** Solo para tests/diagnostics. */
  isLettaUp(): boolean {
    return this.lettaUp;
  }

  /** Solo para tests/diagnostics. */
  pendingCount(): number {
    return this.local.pendingCount();
  }

  /**
   * Solo para tests: ejecuta un ciclo del drainer sincrónicamente sin
   * esperar al `setInterval`. Tras `start()`, los tests pueden forzar
   * un drenado inmediato con este método.
   */
  async runDrainerOnce(): Promise<void> {
    await this.runDrainerCycle();
  }

  // ─── Internas ───────────────────────────────────────────────────────

  private runDrainerCycle(): Promise<void> {
    if (this.drainerInFlight || this.stopped) return Promise.resolve();
    this.drainerInFlight = true;
    const cycle = this.drainOnce().finally(() => {
      this.drainerInFlight = false;
      this.inFlight.delete(cycle);
    });
    this.inFlight.add(cycle);
    return cycle;
  }

  private async drainOnce(): Promise<void> {
    await this.checkLetta();
    if (!this.lettaUp) return;

    // Un borrado del dueño va antes que cualquier envío.
    if (!(await this.applyPendingClear())) return;
    // Pudo llegar otro justo al terminar ese: se mira otra vez, ya sin esperas
    // por medio hasta leer lo pendiente.
    if (this.stopped || this.clearPending()) return;

    const generation = this.clearGeneration;
    const pending = this.local.getPending(this.config.drainer.batch_size);
    if (pending.length === 0) return;

    this.logger.info(`drenando ${pending.length} entradas pendientes a Letta`);
    let drained = 0;
    for (const entry of pending) {
      // Se ha pedido un borrado mientras se drenaba: lo leído ya no vale.
      if (this.clearGeneration !== generation) break;
      try {
        await this.letta.save(entry);
        this.local.markSynced(entry.id);
        drained += 1;
      } catch (err) {
        // Corta el batch (la entrada sigue pendiente); el próximo ciclo lo
        // reintenta. No marcamos down: lo decide el ping de checkLetta.
        this.logger.warn(`drainer falló en entry ${entry.id}: ${String(err)}`);
        break;
      }
    }
    if (drained > 0) {
      this.logger.info(`drenadas ${drained}/${pending.length}`);
    }
  }

  private async checkLetta(): Promise<void> {
    const wasUp = this.lettaUp;
    let up = await this.letta.ping();
    // Parado mientras se esperaba el ping: ya no hay nada que preparar.
    if (this.stopped) return;
    // Si el servidor responde pero aún no resolvimos el agente, intentamos
    // provisionarlo ahora. Sin agente, Letta no es usable para reads/saves.
    if (up && !this.agentReady) {
      try {
        await this.ensureAgent();
        if (this.stopped) return;
        this.agentReady = true;
        // Calienta el modelo de embeddings en background (no bloquea) para que
        // el primer searchSemantic real no pague el cold-start. Ver ADR 0018.
        void this.warmUp();
      } catch (err) {
        this.logger.warn(`no se pudo provisionar/confirmar el agente Letta: ${String(err)}`);
        up = false; // se reintenta en el próximo ciclo del drainer
      }
    }
    this.lettaUp = up && this.agentReady;
    if (!wasUp && this.lettaUp) {
      this.logger.info('Letta volvió arriba');
    } else if (wasUp && !this.lettaUp) {
      this.logger.warn('Letta cayó');
    }
  }

  /**
   * Carga el modelo de embeddings de Ollama con una búsqueda descartable en
   * cuanto el agente está listo. Sin esto, el primer `searchSemantic` real
   * paga el cold-start (varios segundos) y suele expirar, dejando a Shiro sin
   * contexto semántico ese turno. Fire-and-forget: no bloquea el arranque ni
   * es crítico si falla.
   */
  private async warmUp(): Promise<void> {
    try {
      await this.letta.searchSemantic('hola', this.config.user_id, 1);
      this.logger.debug('warm-up de embeddings completado');
    } catch (err) {
      this.logger.debug(`warm-up de embeddings falló (no crítico): ${String(err)}`);
    }
  }

  /**
   * Resuelve el agente Letta a usar (ver ADR 0018):
   *  - Si la config trae `agent_id`, se usa tal cual (override explícito).
   *  - Si no, reutiliza el id persistido en el WAL si el agente sigue
   *    existiendo; si no existe (o no había), crea uno nuevo y lo persiste.
   *
   * Idempotente a nivel de ciclo: una vez `agentReady`, `checkLetta` no
   * vuelve a llamarlo.
   */
  private async ensureAgent(): Promise<void> {
    if (this.config.letta.agent_id !== '') {
      this.letta.setAgentId(this.config.letta.agent_id);
      return;
    }
    const stored = this.local.getMeta(META_AGENT_ID);
    if (stored !== undefined && stored !== '') {
      const exists = await this.letta.agentExists(stored);
      if (this.stopped) return;
      if (exists) {
        this.letta.setAgentId(stored);
        this.logger.info(`agente Letta reutilizado desde el WAL: ${stored}`);
        return;
      }
      this.logger.warn(`agente Letta persistido ${stored} ya no existe; re-provisionando`);
    }
    const id = await this.letta.provisionAgent();
    if (this.stopped) {
      // La base ya está cerrada: no se puede guardar el id. Mejor decirlo que
      // fallar al escribir y que parezca que Letta no contestó.
      this.logger.warn(
        `agente Letta ${id} creado, pero la memoria se paró antes de guardarlo: ` +
          'el próximo arranque creará otro y este quedará sin usar',
      );
      return;
    }
    this.local.setMeta(META_AGENT_ID, id);
    this.letta.setAgentId(id);
    this.logger.info(`agente Letta provisionado y persistido en el WAL: ${id}`);
  }
}
