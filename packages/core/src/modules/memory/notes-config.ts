import { z } from 'zod';

export const NotesSettingsSchema = z.strictObject({
  /** Quién hace el repaso (ADR 0037 §3). */
  reviewer: z.enum(['cloud', 'local', 'none']).default('cloud'),
  /** Minutos sin ningún turno para que empiece un repaso. */
  review_after_minutes: z.number().positive().default(10),
  /** Segundos que se espera la respuesta del modelo. */
  review_timeout_seconds: z.number().positive().default(60),
});

export type NotesSettings = z.infer<typeof NotesSettingsSchema>;

export class NotesConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotesConfigError';
  }
}

/** Valida el bloque `notes:` de la configuración y aplica los valores por defecto. */
export function parseNotesConfig(raw: unknown): NotesSettings {
  const parsed = NotesSettingsSchema.safeParse(raw === undefined ? {} : raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.flatMap((issue) => {
      if (issue.code === 'unrecognized_keys') {
        return issue.keys.map((key) => `${[...issue.path, key].join('.')}: ${issue.message}`);
      }
      return `${issue.path.join('.') || '<raíz>'}: ${issue.message}`;
    });
    throw new NotesConfigError(`config notes inválida — ${problems.join('; ')}`);
  }
  return parsed.data;
}
