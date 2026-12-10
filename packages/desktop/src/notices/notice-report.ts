/**
 * Valida los avisos de un bus sin token antes de enseñarlos (ADR 0036, nota de SE-2).
 */

import {
  clipNoticeText,
  isNoticeChannel,
  isNoticeImportance,
  type NoticeChannel,
  type NoticeImportance,
} from '@proyecto-shiro/core';

export interface NoticeReport {
  id: string;
  importance: NoticeImportance;
  channel: NoticeChannel;
  text: string;
}

const MAX_ID_LENGTH = 80;

export function readNotice(value: unknown): NoticeReport | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { id, importance, channel, text } = value as Record<string, unknown>;
  if (typeof id !== 'string' || id.trim() === '' || id.length > MAX_ID_LENGTH) return undefined;
  if (!isNoticeImportance(importance) || !isNoticeChannel(channel)) return undefined;
  if (typeof text !== 'string') return undefined;

  const clipped = clipNoticeText(text);
  return clipped === '' ? undefined : { id, importance, channel, text: clipped };
}
