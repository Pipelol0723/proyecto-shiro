/**
 * `@proyecto-shiro/core` — API pública browser-safe del cerebro.
 *
 * Cliente típico (cliente desktop con Vite, futuro mobile, etc.):
 *
 *   import {
 *     EventBus, InProcessTransport, Logger,
 *     ModuleLoader, Orchestrator,
 *   } from '@proyecto-shiro/core';
 *   import type { Emotion, EventMap, IEventBus } from '@proyecto-shiro/core';
 *
 * Para utilidades que **dependen de Node** (lectura de YAML del disco
 * vía `ConfigLoader`), importar de `@proyecto-shiro/core/node`. Ese
 * entry NO se puede meter en un bundle browser.
 *
 * Ver ADR 0011.
 */

export const VERSION = '0.1.0';

// Tipos del dominio (emociones, eventos)
export * from './types/index.js';

// Contratos (interfaces de módulos y EventBus/Transport)
export * from './interfaces/index.js';

// Primitivas del core
export { Logger } from './core/logger.js';
export type { LogLevel, LogContext } from './core/logger.js';

export { EventBus } from './core/event-bus.js';
export type { EventBusOptions } from './core/event-bus.js';

export { InProcessTransport } from './core/transports/in-process-transport.js';

export { TransportNotOpenError } from './core/transports/errors.js';

export { WebSocketTransport } from './core/transports/websocket-transport.js';
export type {
  WebSocketTransportOptions,
  WebSocketLike,
  WebSocketCtor,
  Scheduler,
} from './core/transports/websocket-transport.js';

export {
  WIRE_PROTOCOL_VERSION,
  WireEnvelopeSchema,
  makeEnvelope,
  serializeEnvelope,
  parseEnvelope,
} from './core/transports/wire-schema.js';
export type { WireEnvelope, ParseResult } from './core/transports/wire-schema.js';

// Loader y Orchestrator (puros — no usan node:fs)
export { ModuleLoader, ModuleLoaderError } from './core/module-loader.js';
export type { ModuleDeps, ModuleFactory } from './core/module-loader.js';

export { Orchestrator, OrchestratorError } from './core/orchestrator.js';
export type { LoadedModules, OrchestratorOptions } from './core/orchestrator.js';

// Schemas + tipos de config (browser-safe). El ConfigLoader vive en
// `@proyecto-shiro/core/node`.
export * from './config/index.js';

// Precios y estimación del coste por llamada (ADR 0036 §9).
export * from './usage/prices.js';
export * from './usage/cost.js';

// Cuándo la copia de la memoria está atrasada (P-11a).
export { BACKUP_WARN_DAYS, backupAge, daysSince } from './backup/backup-age.js';
export type { BackupAge } from './backup/backup-age.js';

// Schemas + builder del personaje (browser-safe). El CharacterLoader
// vive en `@proyecto-shiro/core/node`.
export * from './character/index.js';

// Implementaciones de módulos LLM (browser-safe — usan fetch).
export { OllamaLLM, OllamaLLMConfigSchema, OllamaLLMError } from './modules/llm/ollama-llm.js';
export type { OllamaLLMConfig } from './modules/llm/ollama-llm.js';

export {
  AnthropicLLM,
  AnthropicLLMConfigSchema,
  AnthropicLLMError,
} from './modules/llm/anthropic-llm.js';
export type { AnthropicLLMConfig, AnthropicLLMOptions } from './modules/llm/anthropic-llm.js';

export {
  HybridRouter,
  HybridRouterConfigSchema,
  HybridRouterError,
  routeByHeuristic,
  requiresToolsByHeuristic,
} from './modules/router/hybrid-router.js';
export type { HybridRouterConfig } from './modules/router/hybrid-router.js';

// STT — cliente HTTP del microservicio Python con faster-whisper.
// Browser-safe (fetch). El audio en tiempo real va por WS directo desde
// el cliente al microservicio; este cliente es solo healthcheck + batch
// para tests/CLI. Ver ADR 0019.
export { WhisperSTT, WhisperSTTConfigSchema, WhisperSTTError } from './modules/stt/whisper-stt.js';
export type { WhisperSTTConfig } from './modules/stt/whisper-stt.js';

// TTS — cliente HTTP del API de ElevenLabs. Browser-safe (fetch), pero
// por contrato se instancia solo en core-host server-side: la API key
// vive en process.env.ELEVENLABS_API_KEY y no debe llegar al browser.
// Ver ADR 0020.
export {
  ElevenLabsTTS,
  ElevenLabsTTSConfigSchema,
  ElevenLabsTTSError,
} from './modules/tts/elevenlabs-tts.js';
export type { ElevenLabsTTSConfig, ElevenLabsTTSOptions } from './modules/tts/elevenlabs-tts.js';

// TTS — cliente del API de Interactions de Gemini (voz diseñada). Solo
// core-host server-side: la clave vive en process.env.GEMINI_API_KEY. Ver ADR 0034.
export { GeminiTTS, GeminiTTSConfigSchema, GeminiTTSError } from './modules/tts/gemini-tts.js';
export type { GeminiTTSConfig, GeminiTTSOptions, TtsUsageSink } from './modules/tts/gemini-tts.js';

// TTS — lector puro de WAV (cabecera RIFF y duración). Ver ADR 0034 §1.
export { parseWav, WavError } from './modules/tts/wav.js';
export type { WavInfo } from './modules/tts/wav.js';

// Avatar — Live2DAvatar (módulo lógico server-side). El render real
// vive en el cliente desktop con `pixi-live2d-display`; este módulo
// maneja la resolución emoción → expressionName y el estado server-side.
// Browser-safe (no toca PIXI). Ver ADR 0021.
export {
  Live2DAvatar,
  Live2DAvatarConfigSchema,
  Live2DAvatarError,
} from './modules/avatar/live2d-avatar.js';
export type { Live2DAvatarConfig, Live2DAvatarOptions } from './modules/avatar/live2d-avatar.js';
export { HIYORI_EXPRESSION_ALIASES } from './modules/avatar/hiyori-expression-aliases.js';

// Tools — registry de herramientas agénticas (ADR 0022). Browser-safe:
// solo agrupa `IToolModule`. Las tools FS/shell (Node-only) se registran
// en el registry desde el bootstrap del core-host en PRs siguientes.
export {
  ToolsRegistry,
  ToolsRegistryConfigSchema,
  ToolsRegistryError,
  toLLMToolDefinitions,
} from './modules/tools/tools-registry.js';
export type { ToolsRegistryConfig } from './modules/tools/tools-registry.js';

// Memoria — toda la pila (LettaMemory sobre el SDK de Letta, LocalMemory
// sobre SQLite nativo, y el MemoryManager que los orquesta) vive en
// `@proyecto-shiro/core/node`: el SDK de Letta no debe entrar al bundle
// browser. Ver ADR 0018.
