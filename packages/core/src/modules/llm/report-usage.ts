import type { Logger } from '../../core/logger.js';
import type { LLMRequest } from '../../interfaces/ILLMModule.js';
import type { LLMCallUsage } from '../../types/usage.js';

export function reportUsage(
  onUsage: LLMRequest['onUsage'],
  usage: LLMCallUsage,
  logger: Logger,
): void {
  try {
    onUsage?.(usage);
  } catch {
    logger.warn('falló el callback onUsage');
  }
}
