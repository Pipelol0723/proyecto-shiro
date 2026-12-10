/**
 * Los avisos que salen por una vía de fuera del chat (ADR 0036, nota de SE-2).
 *
 * Un aviso lleva una importancia, y la importancia dice por qué vías sale.
 * La primera vía es `desktop`: la notificación del sistema, que enseña la app
 * de escritorio. Las demás (el móvil, la superposición) llegan con SE-6.
 */

export const NOTICE_IMPORTANCES = ['low', 'normal', 'high'] as const;
export type NoticeImportance = (typeof NOTICE_IMPORTANCES)[number];

export function isNoticeImportance(value: unknown): value is NoticeImportance {
  return NOTICE_IMPORTANCES.some((importance) => importance === value);
}

/** Si `importance` llega al mínimo que pide una vía. */
export function noticeImportanceReaches(
  importance: NoticeImportance,
  min: NoticeImportance,
): boolean {
  return NOTICE_IMPORTANCES.indexOf(importance) >= NOTICE_IMPORTANCES.indexOf(min);
}

/** Las vías por las que puede salir un aviso. */
export const NOTICE_CHANNELS = ['desktop'] as const;
export type NoticeChannel = (typeof NOTICE_CHANNELS)[number];

export function isNoticeChannel(value: unknown): value is NoticeChannel {
  return NOTICE_CHANNELS.some((channel) => channel === value);
}

/** Lo más largo que puede ser el texto de un aviso, en caracteres. */
export const NOTICE_TEXT_MAX = 300;

/**
 * Deja un texto en una línea y dentro de `NOTICE_TEXT_MAX`. Cuenta
 * caracteres, no unidades UTF-16, para no partir un emoji. Si no queda nada
 * que se vea, devuelve un texto vacío.
 */
export function clipNoticeText(text: string): string {
  const line = text.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  // Solo con caracteres que no se ven (el espacio de ancho cero, las marcas
  // de dirección) saldría un aviso en blanco.
  if (!/[^\s\p{Cf}]/u.test(line)) return '';
  const chars = [...line];
  if (chars.length <= NOTICE_TEXT_MAX) return line;
  return `${chars
    .slice(0, NOTICE_TEXT_MAX - 1)
    .join('')
    .trimEnd()}…`;
}
