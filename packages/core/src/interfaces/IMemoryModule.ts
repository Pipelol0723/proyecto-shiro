import type { MemoryScope } from '../types/memory-scope.js';

export interface MemoryEntry {
  /**
   * Identificador único de la entrada. UUID v7 generado por el caller
   * (típicamente el pipeline) antes de pasarla a `save`. Se usa como
   * clave externa al sincronizar con backends remotos (Letta) para
   * garantizar idempotencia. Ver ADR 0017.
   */
  id: string;
  /**
   * Rol del turno:
   * - `user` / `assistant`: conversación normal.
   * - `tool`: acción agéntica que Shiro ejecutó (ADR 0022 §6). El `text`
   *   es un resumen legible en primera persona (alimenta el contexto del
   *   LLM y los embeddings de `searchSemantic`); los detalles estructurados
   *   (tool, args, resultado, aprobación) viajan en `metadata` con la forma
   *   de {@link ToolTurnMetadata}.
   */
  role: 'user' | 'assistant' | 'tool';
  text: string;
  /** ISO 8601 timestamp. */
  timestamp: string;
  /**
   * Identificador del usuario. En la mayoría de instalaciones será
   * un valor constante (un solo dueño del companion), pero el campo
   * permite futuras multi-usuario.
   */
  userId: string;
  /** Metadata libre (emoción detectada, modelo usado, etc.). */
  metadata?: Record<string, unknown>;
  /**
   * De qué almacén salió la entrada (ADR 0037 §6). Lo pone quien la lee, no
   * quien la guarda: al guardar no se mira, porque el almacén lo decide el
   * ámbito del turno. Si falta, es `private`.
   */
  scope?: MemoryScope;
}

/**
 * Forma de `metadata` en los turnos con `role: 'tool'` (ADR 0022 §6). Se
 * guarda íntegra en el WAL local; Letta solo conserva el `text` + el tag de
 * rol (la metadata estructurada no se persiste en Letta, ver `letta-memory`).
 */
export interface ToolTurnMetadata {
  /** Marca discriminante para distinguir estos turnos en `metadata`. */
  kind: 'tool';
  /** Id namespaced de la tool ejecutada (p.ej. `fs:read`). */
  toolId: string;
  /** Nombre LLM-safe de la tool (p.ej. `fs_read`). */
  toolName: string;
  /** Argumentos con los que se invocó (tal cual los pasó el modelo). */
  args: unknown;
  /** Resultado simplificado de la ejecución. */
  result: { ok: boolean; output: string };
  /**
   * Decisión de aprobación: `true`/`false` para tools `confirm`, `null` para
   * tools `auto` (no requieren aprobación).
   */
  approved: boolean | null;
}

/**
 * Forma de `metadata` en los turnos `role: 'tool'` que resumen una **sesión de
 * self-dev** (ADR 0023, Fase 2). Reusa el rol `tool` (memoria interna, filtrada
 * del chat) — así Shiro recuerda qué propuso sin un rol nuevo ni migración de
 * SQLite. Como con {@link ToolTurnMetadata}, la estructura vive en el WAL; a
 * Letta va solo el `text`.
 */
export interface SelfDevTurnMetadata {
  /** Marca discriminante para distinguir estos turnos de los de `tool`. */
  kind: 'selfdev';
  /** Tema que arrancó la sesión. */
  topic: string;
  /** True si terminó abriendo un PR. */
  ok: boolean;
  /** URL del PR, si se abrió (`ok`). */
  prUrl?: string;
  /** Rama `shiro/<topic>` (queda viva aun si `!ok`, para inspección). */
  branch?: string;
  /** Motivo del fallo, si `!ok`. */
  reason?: string;
  /** Resumen de lo que cambió (la respuesta final del LLM), si lo hubo. */
  summary?: string;
}

/** Opciones de {@link IMemoryModule.getRecent}. */
export interface RecentOptions {
  /**
   * Id de una entrada que no debe aparecer en el resultado. El pipeline pasa
   * el del mensaje que está contestando: ya está guardado cuando se lee el
   * historial, y va aparte como texto de la petición. No gasta hueco del
   * `limit`.
   */
  excludeId?: string;
}

/** Filtros de {@link IMemoryModule.query}. Todos son opcionales menos `limit`. */
export interface MemoryQuery {
  /** Solo entradas con uno de estos roles. Sin él, todos. Con una lista vacía no sale nada. */
  roles?: readonly MemoryEntry['role'][];
  /**
   * Desde este instante, incluido. Una fecha ISO 8601 con su zona: se compara
   * como instante, no como texto. Si no es una fecha, la lectura falla.
   */
  since?: string;
  /** Hasta este instante, sin incluirlo. Como `since`. */
  until?: string;
  /** Solo las entradas que van después de esta en el orden de la lectura. */
  afterId?: string;
  /**
   * `true`: solo lo que Shiro dijo por su cuenta (la respuesta de un turno propio).
   * `false`: todo menos eso. Sin él, no se mira.
   */
  ownTurn?: boolean;
  /** Cuántas entradas como mucho. */
  limit: number;
  /** Si hay más que `limit`, cuáles se quedan: las más recientes (por defecto) o las más antiguas. */
  keep?: 'newest' | 'oldest';
}

/** Qué borra {@link IMemoryModule.clear}. Sin `since`, toda la conversación. */
export interface ClearOptions {
  /** Borra los turnos desde este instante (fecha ISO 8601), incluido. */
  since?: string;
}

/**
 * Contrato de un módulo de memoria persistente.
 *
 * Implementaciones previstas (Fase 3):
 * - `LettaMemory`: long-term memory inteligente vía Letta (Docker).
 * - `LocalMemory`: SQLite simple, fallback si Letta no disponible.
 *
 * Ambas implementan los mismos métodos. La diferencia es la sofisticación
 * (Letta hace consolidación y búsqueda semántica nativas; LocalMemory
 * solo guarda y devuelve por orden cronológico).
 */
export interface IMemoryModule {
  readonly id: string;

  /** Persiste una entrada (turno de conversación). */
  save(entry: MemoryEntry): Promise<void>;

  /**
   * Recupera los últimos `limit` turnos del usuario indicado,
   * ordenados de más antiguo a más reciente (apto para incluir
   * directo en el contexto del LLM).
   */
  getRecent(userId: string, limit: number, options?: RecentOptions): Promise<MemoryEntry[]>;

  /**
   * Lectura con filtros, de más antiguo a más reciente (ADR 0037 §7).
   * Opcional — solo las implementaciones con almacén local la soportan.
   *
   * Si no se puede leer, o si `afterId` no existe, la promesa se rechaza: no
   * devuelve una lista vacía, para que un fallo no se confunda con «no hay
   * nada».
   */
  query?(filter: MemoryQuery): Promise<MemoryEntry[]>;

  /**
   * Búsqueda semántica por similitud (embeddings). Opcional —
   * solo implementaciones como Letta lo soportan nativamente.
   */
  searchSemantic?(query: string, userId: string, limit: number): Promise<MemoryEntry[]>;

  /**
   * Borra la conversación: entera, o desde un instante si se da `since`. Solo
   * lo pide el dueño; nada se borra solo (ADR 0017, nota 2026-11-19).
   */
  clear(userId: string, options?: ClearOptions): Promise<void>;
}
