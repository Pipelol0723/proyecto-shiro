/**
 * El bloque `initiative:` de la configuración, entero (ADR 0036 §3, §5, §7 y §8).
 *
 * El esquema de `ConfigLoader` solo conoce `monthly_cap_usd` y deja pasar lo
 * demás; aquí se valida todo el bloque, en la parte de Node, como `selfdev:`.
 * Es estricto: una clave que no existe es un error y no se ignora, porque una
 * errata en un interruptor dejaría encendido lo que el dueño quiso apagar.
 *
 * Los interruptores de `kinds` salen de la lista cerrada de disparos
 * espontáneos, que incluye sacar un apunte (`date` y `topic`, ADR 0037 §5)
 * y opinar y proponer (`opinion`, `break` e `improve`, IN-9): al añadir
 * uno no hay que tocar este archivo. Un encargo no tiene
 * interruptor: se dice en cualquier nivel.
 */

import { z } from 'zod';
import { INITIATIVE_LEVELS } from '../types/initiative.js';
import { SPONTANEOUS_KINDS } from '../types/turn.js';
import { InitiativeConfigSchema } from '../usage/prices.js';

const TriggerKindSchema = z.enum(SPONTANEOUS_KINDS);

export const InitiativeSettingsSchema = z.strictObject({
  ...InitiativeConfigSchema.shape,
  level: z.enum(INITIATIVE_LEVELS).default('off'),
  voice: z.enum(['cloud', 'local']).default('cloud'),
  judge: z.enum(['local', 'cloud', 'none']).default('local'),
  judge_timeout_seconds: z.number().positive().default(30),
  return_after_minutes: z.number().positive().default(30),
  greeting_after_minutes: z.number().positive().default(240),
  /** Minutos de pausa tras una conversación para que Shiro pueda opinar. */
  opinion_after_minutes: z.number().positive().default(10),
  /** Minutos seguidos delante para que proponga un descanso. */
  break_after_minutes: z.number().positive().default(120),
  /** Minutos sin estar delante para que cuente como un descanso. */
  break_rest_minutes: z.number().positive().default(5),
  /** Turnos fallidos en la última hora para que proponga mirar qué pasa. */
  improve_after_failures: z.number().int().positive().default(3),
  min_interval_minutes: z.number().positive().optional(),
  kinds: z.partialRecord(TriggerKindSchema, z.boolean()).default({}),
});

export type InitiativeSettings = z.infer<typeof InitiativeSettingsSchema>;

export class InitiativeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InitiativeConfigError';
  }
}

/** Valida el bloque `initiative:` de la configuración y aplica los valores por defecto. */
export function parseInitiativeConfig(raw: unknown): InitiativeSettings {
  const parsed = InitiativeSettingsSchema.safeParse(raw === undefined ? {} : raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.flatMap((issue) => {
      if (issue.code === 'unrecognized_keys') {
        return issue.keys.map((key) => `${[...issue.path, key].join('.')}: ${issue.message}`);
      }
      return `${issue.path.join('.') || '<raíz>'}: ${issue.message}`;
    });
    throw new InitiativeConfigError(`config initiative inválida — ${problems.join('; ')}`);
  }
  return parsed.data;
}
