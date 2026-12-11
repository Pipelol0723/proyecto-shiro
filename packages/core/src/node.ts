/**
 * `@proyecto-shiro/core/node` — entry point con utilidades que dependen
 * de APIs Node (file system, process, etc.).
 *
 * Importar solo desde código que **garantiza correr en Node**:
 * scripts CLI, tests, backend de Electron/Tauri, microservicios.
 *
 * El cliente browser (Vite, Tauri renderer) NO debe importar de aquí —
 * Vite incluiría `node:fs` en el bundle y rompería el build.
 *
 * Ver ADR 0011 (split del core en entries browser-safe vs Node-only).
 */

export { ConfigLoader, ConfigValidationError } from './config/config-loader.js';

export { CharacterLoader, CharacterValidationError } from './character/character-loader.js';

// Módulos con dependencias nativas / SDKs server-side — solo Node.
export { LocalMemory, MemoryCursorNotFoundError } from './modules/memory/local-memory.js';
export type { LocalMemoryOptions } from './modules/memory/local-memory.js';
export { NoteStore, NOTE_LIMITS } from './modules/memory/note-store.js';
export type {
  NoteLimits,
  ReviewMarker,
  NoteApplyResult,
  NoteRejectionReason,
} from './modules/memory/note-store.js';

export { UsageLedger } from './usage/usage-ledger.js';
export type { UsageLedgerOptions, UsageMonthRow, UsageMonthSummary } from './usage/usage-ledger.js';
export {
  InitiativeConfigError,
  InitiativeSettingsSchema,
  parseInitiativeConfig,
} from './initiative/initiative-config.js';
export type { InitiativeSettings } from './initiative/initiative-config.js';
export {
  NoticesConfigError,
  NoticesSettingsSchema,
  parseNoticesConfig,
} from './notices/notices-config.js';
export type { NoticesSettings } from './notices/notices-config.js';
export { SensesConfigError, parseSensesConfig } from './senses/senses-config.js';
export type { SenseSettings, SenseSettingsSpec, SensesSettings } from './senses/senses-config.js';
export { LiveConfigError, LiveSettingsSchema, parseLiveConfig } from './live/live-config.js';
export type { LiveSettings } from './live/live-config.js';
export {
  ComputerSense,
  ComputerSenseSettingsSchema,
  MAX_PROGRAMS,
  NO_PROGRAM,
  OTHER_PROGRAM,
  PROGRAM_KINDS,
  computerSenseSpec,
  normalizeExecutable,
} from './modules/senses/computer-sense.js';
export type {
  ComputerReader,
  ComputerReading,
  ComputerSenseSettings,
  ProgramKind,
} from './modules/senses/computer-sense.js';
export {
  MusicSense,
  MusicSenseSettingsSchema,
  NO_PLAYER,
  MAX_PLAYERS,
  MUSIC_LEVEL_FLOOR,
  MUSIC_HOLD_MS,
  musicSenseSpec,
} from './modules/senses/music-sense.js';
export type { MusicSenseSettings } from './modules/senses/music-sense.js';
export {
  DiscordSense,
  DiscordSenseSettingsSchema,
  discordSenseSpec,
  DISCORD_EXECUTABLES,
} from './modules/senses/discord-sense.js';
export type { DiscordSenseSettings } from './modules/senses/discord-sense.js';
export type { AudioFlow, AudioReader, AudioSession } from './modules/senses/audio-reader.js';
export {
  MAX_SCENES,
  NO_SCENE,
  OTHER_SCENE,
  ObsSense,
  ObsSenseSettingsSchema,
  obsSenseSpec,
} from './modules/senses/obs-sense.js';
export type { ObsReader, ObsReading, ObsSenseSettings } from './modules/senses/obs-sense.js';
export {
  NotesConfigError,
  NotesSettingsSchema,
  parseNotesConfig,
} from './modules/memory/notes-config.js';
export type { NotesSettings } from './modules/memory/notes-config.js';
export {
  PublicMemoryConfigError,
  PublicMemorySettingsSchema,
  assertSeparateStores,
  derivePublicDbPath,
  parsePublicMemoryConfig,
  publicMemoryManagerConfig,
} from './modules/memory/public-memory-config.js';
export type {
  MemoryStoreIdentity,
  PublicMemorySettings,
} from './modules/memory/public-memory-config.js';
export { InitiativeStore } from './initiative/initiative-store.js';
export type { InitiativePacing, InitiativeStoreOptions } from './initiative/initiative-store.js';
export { PresenceStore } from './presence/presence-store.js';
export type { PresenceStoreOptions } from './presence/presence-store.js';
export {
  ReminderStore,
  ReminderLimitError,
  REMINDER_IMPORTANCES,
  REMINDER_TTL_MS,
  REMINDER_TEXT_MAX,
  REMINDERS_MAX,
  quoteReminderText,
} from './initiative/reminder-store.js';
export type {
  Reminder,
  ReminderImportance,
  ReminderState,
  ReminderStoreOptions,
} from './initiative/reminder-store.js';

// LettaMemory usa el SDK de Letta (`@letta-ai/letta-client`) — server-side,
// fuera del bundle browser. Ver ADR 0018.
export {
  LettaMemory,
  LettaMemoryConfigSchema,
  LettaMemoryError,
} from './modules/memory/letta-memory.js';
export type { LettaMemoryConfig, LettaClientLike } from './modules/memory/letta-memory.js';

export {
  MemoryManager,
  MemoryManagerConfigSchema,
  MemoryManagerError,
  hasPendingClear,
  inspectLettaSync,
  reindexFromLocal,
} from './modules/memory/memory-manager.js';
export type {
  MemoryManagerConfig,
  MemoryManagerBackends,
} from './modules/memory/memory-manager.js';

// SystemTTS — wrapper de `say.js` para usar la voz nativa del OS como
// fallback cuando ElevenLabs cae (ADR 0020). Usa child_process + FS
// para exportar a WAV; estrictamente Node-only.
export { SystemTTS, SystemTTSConfigSchema, SystemTTSError } from './modules/tts/system-tts.js';
export type { SystemTTSConfig, SystemTTSDeps } from './modules/tts/system-tts.js';

// Tools de filesystem (ADR 0022 §3) — Node-only (`node:fs`). El scope
// guard (`FsScope`) valida que cada ruta cae dentro de los paths
// permitidos. `registerFsTools` las instancia y registra en el slot
// `tools` desde el bootstrap del core-host.
export { FsScope, FsScopeConfigSchema, expandTilde } from './modules/tools/fs/fs-scope.js';
export type { FsScopeConfig, ResolveResult } from './modules/tools/fs/fs-scope.js';
export {
  FsReadTool,
  FsListTool,
  FsWriteTool,
  FsDeleteTool,
  FsToolError,
  registerFsTools,
} from './modules/tools/fs/fs-tools.js';
export {
  registerReminderTools,
  RemindersCreateTool,
  RemindersListTool,
  RemindersCancelTool,
  REMINDER_MAX_AHEAD_MS,
} from './modules/tools/reminders/reminder-tools.js';
export type {
  ReminderToolStore,
  ReminderToolsDeps,
} from './modules/tools/reminders/reminder-tools.js';

// Tool shell:exec (ADR 0022 §3) — Node-only. Allowlist de comandos +
// patrón de args, spawn sin shell (cero inyección), cwd acotado + timeout.
export {
  ShellExecTool,
  ShellAllowlist,
  ShellToolConfigSchema,
  ShellToolError,
  registerShellTool,
} from './modules/tools/shell/shell-tool.js';
export type { ShellToolConfig, AllowCheck } from './modules/tools/shell/shell-tool.js';

// Tools de self-improvement (ADR 0023) — juego SEPARADO scoped al worktree
// aislado, con denylist de inmutables. Node-only. La cimentación (este PR);
// el `SelfDevSession` que las cablea llega en PRs siguientes.
export { isImmutable, immutablePathError } from './modules/tools/selfdev/immutable-paths.js';
export {
  SelfDevConfigSchema,
  SelfDevConfigError,
  SelfDevWriteGuard,
  parseSelfDevConfig,
  createSelfDevFsRegistry,
  createSelfDevShell,
} from './modules/tools/selfdev/selfdev-tools.js';
export type { SelfDevConfig } from './modules/tools/selfdev/selfdev-tools.js';
export {
  WorktreeManager,
  createWorktreeManager,
  slugTopic,
} from './modules/tools/selfdev/worktree.js';
export type { GitExec, GitResult, WorktreeInfo } from './modules/tools/selfdev/worktree.js';
export { GhPrCreateTool, createGhPrCreateTool } from './modules/tools/selfdev/gh-pr.js';
export type { GhExec } from './modules/tools/selfdev/gh-pr.js';
