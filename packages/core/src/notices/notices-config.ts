/**
 * El bloque `notices:` de la configuración, entero (ADR 0036, nota de SE-2).
 *
 * Cada vía tiene su sub-bloque. Es estricto, como `initiative:` y `senses:`:
 * una clave que no existe es un error y no se ignora, porque una errata
 * dejaría saliendo en una notificación lo que el dueño quiso callar.
 */

import { z } from 'zod';
import { NOTICE_IMPORTANCES } from '../types/notices.js';

const DesktopNoticesSchema = z.strictObject({
  /** `false`: el servidor no pide la notificación a ninguna copia de la app. */
  enabled: z.boolean().default(true),
  /** Desde qué importancia sale el aviso por esta vía. */
  min_importance: z.enum(NOTICE_IMPORTANCES).default('normal'),
  /** `false`: la notificación dice que hay un aviso, sin su texto. */
  show_text: z.boolean().default(true),
});

// Un sub-bloque con todo comentado llega como `null`: es un bloque vacío.
const emptyAsBlock = (value: unknown): unknown => value ?? {};

export const NoticesSettingsSchema = z.strictObject({
  desktop: z.preprocess(emptyAsBlock, DesktopNoticesSchema),
});

export type NoticesSettings = z.infer<typeof NoticesSettingsSchema>;

export class NoticesConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoticesConfigError';
  }
}

/** Valida el bloque `notices:` de la configuración y aplica los valores de partida. */
export function parseNoticesConfig(raw: unknown): NoticesSettings {
  const parsed = NoticesSettingsSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const problems = parsed.error.issues.flatMap((issue) => {
      if (issue.code === 'unrecognized_keys') {
        return issue.keys.map((key) => `${[...issue.path, key].join('.')}: ${issue.message}`);
      }
      return `${issue.path.join('.') || '<raíz>'}: ${issue.message}`;
    });
    throw new NoticesConfigError(`config notices inválida — ${problems.join('; ')}`);
  }
  return parsed.data;
}
