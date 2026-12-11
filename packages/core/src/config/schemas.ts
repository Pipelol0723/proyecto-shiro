/**
 * Schemas zod para los archivos de configuración del runtime.
 *
 * Convenciones (ADR 0006):
 * - Schemas son la fuente única de verdad. Los tipos TS se infieren con
 *   `z.infer<typeof X>` — no se duplica la estructura a mano.
 * - El nivel "config" interno de cada slot queda como `Record<string, unknown>`
 *   porque cada módulo concreto validará su propia config con su propio
 *   schema (separación de responsabilidades).
 * - `version` es un literal numérico explícito — cuando cambiemos la
 *   forma del archivo, subimos el número y el loader puede emitir un
 *   error claro sobre versiones incompatibles.
 */

import { z } from 'zod';
import { InitiativeConfigSchema, UsageConfigSchema } from '../usage/prices.js';

// ─────────────────────────────────────────────────────────────────────
// modules.config.yaml
// ─────────────────────────────────────────────────────────────────────

/**
 * Forma genérica de un "slot" de módulo: indica qué implementación está
 * activa, su config específica, y opcionalmente una cadena de fallbacks.
 *
 * Ejemplo (TTS, ver ADR 0020):
 *   active: ElevenLabsTTS
 *   fallback_chain: [GeminiTTS, SystemTTS]
 *   config: { voice_id: '...', model_id: 'eleven_multilingual_v2', ... }
 *   providers: { GeminiTTS: { voice: '...' } }
 *
 * `config` es la configuración del módulo activo. `providers` guarda la
 * de los respaldos de `fallback_chain`, por nombre (ADR 0034 §3). Hoy solo
 * lo lee el slot `tts`; el esquema es común para no duplicarlo.
 */
const ModuleSlotSchema = z.object({
  active: z.string().min(1, 'el nombre del módulo activo no puede estar vacío'),
  fallback_chain: z.array(z.string().min(1)).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  providers: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
});

/**
 * El LLM tiene dos sub-slots (local y cloud) porque el HybridRouter
 * decide cuál usar para cada mensaje. No es un slot único.
 */
const LLMSlotSchema = z.object({
  local: ModuleSlotSchema,
  cloud: ModuleSlotSchema,
});

const CharacterRefSchema = z.object({
  file: z.string().min(1, 'la ruta al archivo del personaje no puede estar vacía'),
});

export const ModulesConfigSchema = z.object({
  version: z.literal(1),
  modules: z.object({
    llm: LLMSlotSchema,
    router: ModuleSlotSchema,
    stt: ModuleSlotSchema,
    tts: ModuleSlotSchema,
    memory: ModuleSlotSchema,
    avatar: ModuleSlotSchema,
    // Slot de herramientas agénticas (ADR 0022). `.default` para no
    // romper configs/tests que aún no lo declaren: si falta, se asume el
    // registry vacío.
    tools: ModuleSlotSchema.default({ active: 'ToolsRegistry' }),
  }),
  character: CharacterRefSchema,
  // Config de self-improvement (ADR 0023). Top-level a propósito ("config
  // separada" del slot `tools` del usuario). Opcional: si falta el bloque o
  // `enabled` no es `true`, self-dev está apagado. Se valida en detalle con `parseSelfDevConfig` en el módulo
  // Node-only (mismo patrón que cada slot valida su propia `config`), para
  // que este schema siga siendo browser-safe.
  selfdev: z.record(z.string(), z.unknown()).optional(),
  usage: UsageConfigSchema.prefault({}),
  initiative: InitiativeConfigSchema.prefault({}),
  // El bloque entero se valida con `parseNotesConfig` en la parte de Node.
  notes: z.record(z.string(), z.unknown()).optional(),
  // Igual: lo valida `parseSensesConfig`, que conoce los sentidos registrados.
  // Con todo comentado el bloque llega como `null`.
  senses: z.record(z.string(), z.unknown()).nullish(),
  // Igual: lo valida `parseNoticesConfig`.
  notices: z.record(z.string(), z.unknown()).nullish(),
  // Igual: lo valida `parseLiveConfig`.
  live: z.record(z.string(), z.unknown()).nullish(),
});

export type ModuleSlot = z.infer<typeof ModuleSlotSchema>;
export type LLMSlot = z.infer<typeof LLMSlotSchema>;
export type ModulesConfig = z.infer<typeof ModulesConfigSchema>;

// ─────────────────────────────────────────────────────────────────────
// devices.config.yaml
// ─────────────────────────────────────────────────────────────────────

/**
 * Schema permisivo a propósito. Los dispositivos reales llegan en
 * Fase 11 o antes (Arduino) — cuando sepamos la forma concreta de
 * cada tipo, narrowing del schema con z.discriminatedUnion.
 *
 * Por ahora cualquier objeto con un `id` string y un `type` string vale.
 */
const DeviceSchema = z
  .object({
    id: z.string().min(1),
    type: z.string().min(1),
  })
  .catchall(z.unknown());

export const DevicesConfigSchema = z.object({
  version: z.literal(1),
  devices: z.array(DeviceSchema),
});

export type Device = z.infer<typeof DeviceSchema>;
export type DevicesConfig = z.infer<typeof DevicesConfigSchema>;
