/**
 * Re-exports públicos del paquete de tipos.
 * Los clientes externos (futuro mobile, arduino-bridge, etc.) importan desde
 * `@proyecto-shiro/core` y las definiciones se canalizan a través de aquí.
 */

export type { Emotion } from './emotions.js';
export { EMOTIONS, isEmotion } from './emotions.js';

export type {
  EventMap,
  EventName,
  GeminiVoiceStatus,
  LastBackupInfo,
  ServiceReadiness,
  ServiceStatus,
  SystemHealthReport,
} from './events.js';

export type { ActivityMode } from './activity.js';
export { ACTIVITY_MODES, isActivityMode } from './activity.js';

export type { MemoryScope } from './memory-scope.js';
export { MEMORY_SCOPES, isMemoryScope } from './memory-scope.js';

export type {
  SenseFactSpec,
  SenseFactValue,
  SenseFacts,
  SenseFactsSpec,
  SenseScope,
  SenseSource,
  SenseStatus,
  SenseTrust,
} from './senses.js';
export {
  SENSE_MIN_INTERVAL_SECONDS,
  SENSE_SOURCES,
  SENSE_STATUSES,
  checkSenseFacts,
  sameSenseFacts,
  senseFactTrust,
  senseSpecProblems,
} from './senses.js';

export type { MemoryClearRejection, MemoryClearScope } from './memory-clear.js';
export { MEMORY_CLEAR_SCOPES, isMemoryClearScope } from './memory-clear.js';

export type { Note, NoteChange, NoteImportance, NoteKind, NoteState } from './notes.js';
export {
  NOTE_IMPORTANCES,
  NOTE_KINDS,
  NOTE_STATES,
  addDays,
  isNoteDay,
  localDay,
  noteDay,
} from './notes.js';

export type { ToolReport } from './tool-report.js';

export type { ChannelState, ChannelStatus } from './live.js';
export { CHANNEL_STATES } from './live.js';

export type { NoticeChannel, NoticeImportance } from './notices.js';
export {
  NOTICE_CHANNELS,
  NOTICE_IMPORTANCES,
  NOTICE_TEXT_MAX,
  clipNoticeText,
  isNoticeChannel,
  isNoticeImportance,
  noticeImportanceReaches,
} from './notices.js';

export type { InitiativeLevel } from './initiative.js';
export { INITIATIVE_LEVELS, isInitiativeLevel } from './initiative.js';

export type {
  MomentKind,
  OccasionKind,
  ProposalKind,
  SpontaneousKind,
  TriggerKind,
  TriggerSense,
  TurnOrigin,
  TurnOutcome,
  TurnTrigger,
} from './turn.js';
export {
  OCCASION_KINDS,
  PROPOSAL_KINDS,
  SPONTANEOUS_KINDS,
  TURN_TRIGGERS,
  isOwnTurnEntry,
  isReminderEntry,
  isTurnTrigger,
  turnTrigger,
} from './turn.js';

export type { TurnFailureReason } from './turn-failure.js';
export { TURN_FAILURE_REASONS, classifyTurnFailure, isTurnFailureReason } from './turn-failure.js';

export type { LLMCallUsage, TTSCallUsage } from './usage.js';
