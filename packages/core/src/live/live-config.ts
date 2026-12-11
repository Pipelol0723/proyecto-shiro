/**
 * El bloque `live:` de la configuración, entero (ADR 0039 §11): la faceta de
 * los directos.
 *
 * Es estricto, como `initiative:` y `senses:`: una clave que no existe es un
 * error y no se ignora, porque una errata dejaría encendido lo que el dueño
 * quiso apagar. Todo viene apagado y, mientras el bus no tenga token, solo se
 * enciende aquí, en el archivo.
 *
 * D-1 trae lo que usa: si la faceta está encendida y el canal de Twitch. El
 * resto del bloque del ADR (quién escribe los turnos propios, su tope, su
 * intervalo y las listas del filtro) llega con D-2, que es quien lo usa.
 */

import { z } from 'zod';

/** Un nombre de usuario de Twitch: letras, cifras y `_`, de 3 a 25. */
const TWITCH_LOGIN = /^[a-z0-9][a-z0-9_]{2,24}$/;

const TwitchSchema = z
  .strictObject({
    /** `false`: Shiro no se conecta al chat. */
    enabled: z.boolean().default(false),
    /** El canal del dueño: su nombre de usuario de Twitch, el de la dirección del canal. */
    channel: z.string().trim().toLowerCase().default(''),
  })
  .superRefine((twitch, ctx) => {
    if (twitch.channel !== '' && !TWITCH_LOGIN.test(twitch.channel)) {
      ctx.addIssue({
        code: 'custom',
        path: ['channel'],
        message: 'no es un nombre de usuario de Twitch (letras, cifras y _, de 3 a 25)',
      });
    }
    if (twitch.enabled && twitch.channel === '') {
      ctx.addIssue({ code: 'custom', path: ['channel'], message: 'falta el canal del dueño' });
    }
  });

// Un sub-bloque con todo comentado llega como `null`: es un bloque vacío.
const emptyAsBlock = (value: unknown): unknown => value ?? {};

export const LiveSettingsSchema = z.strictObject({
  /**
   * `false`: nada de la faceta se conecta, habla ni actúa, diga lo que diga
   * el resto del bloque. Quien use un canal mira los dos: este y el suyo.
   */
  enabled: z.boolean().default(false),
  twitch: z.preprocess(emptyAsBlock, TwitchSchema),
});

export type LiveSettings = z.infer<typeof LiveSettingsSchema>;

export class LiveConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveConfigError';
  }
}

/** Valida el bloque `live:` de la configuración y aplica los valores de partida. */
export function parseLiveConfig(raw: unknown): LiveSettings {
  const parsed = LiveSettingsSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    const problems = parsed.error.issues.flatMap((issue) => {
      if (issue.code === 'unrecognized_keys') {
        return issue.keys.map((key) => `${[...issue.path, key].join('.')}: ${issue.message}`);
      }
      return `${issue.path.join('.') || '<raíz>'}: ${issue.message}`;
    });
    throw new LiveConfigError(`config live inválida — ${problems.join('; ')}`);
  }
  return parsed.data;
}
