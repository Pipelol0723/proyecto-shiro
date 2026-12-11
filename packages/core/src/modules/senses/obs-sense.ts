/**
 * El sentido de OBS (D-1, ADR 0039 §2): si OBS emite, qué escena se ve y, si
 * el dueño señala cuál es la fuente de audio de Shiro, si está silenciada.
 *
 * Es el primer sentido de ámbito público: lo que cuenta ya lo ve quien mira
 * el directo, así que sus datos entran en turnos de los dos ámbitos.
 *
 * El nombre que la escena tiene en OBS no sale de aquí. Se busca en la tabla
 * del dueño, que le da el nombre que Shiro dice; una que no está en la tabla
 * es «otra escena», sin nombre (ADR 0038 §3).
 *
 * OBS cerrado no es un fallo: es «no emite» y «ninguna escena». Así el
 * servidor sigue preguntando al ritmo normal y se entera pronto de que se
 * abrió; tras un fallo esperaría cada vez más, hasta quince minutos.
 */

import { z } from 'zod';
import type { ISense } from '../../interfaces/ISense.js';
import type { SenseSettingsSpec } from '../../senses/senses-config.js';
import type { SenseFacts, SenseFactsSpec } from '../../types/senses.js';
import { spokenNameSchema } from './spoken-name.js';

/** Una escena que no está en la tabla. */
export const OTHER_SCENE = 'other';
/** OBS no está abierto, o su servidor de control está apagado. */
export const NO_SCENE = 'none';

/**
 * Lo que se lee de OBS. Que nadie escuche en su puerto es `open: false`. Todo
 * lo demás que impida leer (una contraseña que no vale, una respuesta que no
 * se entiende) no es una lectura: quien lee lanza un error.
 */
export type ObsReading =
  | {
      /** OBS no está abierto, o su servidor de control está apagado. */
      open: false;
    }
  | {
      open: true;
      streaming: boolean;
      /** El nombre que tiene en OBS la escena que se ve. */
      scene: string;
      /** Si la fuente de audio que se pidió mirar está silenciada. */
      sourceMuted?: boolean;
    };

/**
 * Quien lee de OBS. El servidor tiene el suyo; los tests, uno de mentira. Se
 * crea ya con el puerto, la contraseña y la fuente de audio que mirar. Sus
 * errores se anotan en el registro de depuración: no llevan la contraseña ni
 * el nombre de ninguna escena.
 */
export interface ObsReader {
  start(signal: AbortSignal): Promise<void>;
  read(signal: AbortSignal): Promise<ObsReading>;
  stop(): Promise<void>;
}

/** Cuántas escenas caben en la tabla: sus nombres van al contexto del modelo. */
export const MAX_SCENES = 100;

/**
 * El nombre que algo tiene en OBS: una línea, tal cual se escribió allí. Solo
 * se compara, nunca se dice ni se enseña, así que admite lo que OBS admite,
 * emojis compuestos incluidos.
 */
const obsNameSchema = z
  .string()
  .max(200)
  .refine((name) => name.trim() !== '', 'falta el nombre')
  .refine(
    (name) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(name),
    'el nombre va en una sola línea y sin caracteres de control',
  );

const SceneSchema = z.strictObject({
  /** Cómo la dice Shiro: «la escena del juego». */
  name: spokenNameSchema([OTHER_SCENE, NO_SCENE]),
  /** Si Shiro puede cambiar a ella. Lo usarán las manos del directo (ADR 0039 §6). */
  switchable: z.boolean().default(false),
});

export const ObsSenseSettingsSchema = z.strictObject({
  /** El puerto del servidor de control de OBS. Siempre en este equipo. */
  port: z.number().int().min(1).max(65_535).default(4455),
  /** Las escenas que Shiro puede nombrar, por su nombre exacto en OBS. */
  scenes: z
    .record(z.string(), SceneSchema)
    .default({})
    .superRefine((scenes, ctx) => {
      const keys = Object.keys(scenes);
      if (keys.length > MAX_SCENES) {
        ctx.addIssue({
          code: 'custom',
          message: `la tabla admite ${String(MAX_SCENES)} escenas como mucho`,
        });
      }
      for (const key of keys) {
        const result = obsNameSchema.safeParse(key);
        if (!result.success) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: result.error.issues[0]?.message ?? 'el nombre no vale',
          });
        }
      }
    }),
  /**
   * El nombre exacto en OBS de la fuente de audio por la que sale Shiro. Sin
   * él no se mira si está silenciada.
   */
  shiro_audio_source: obsNameSchema.optional(),
});
export type ObsSenseSettings = z.infer<typeof ObsSenseSettingsSchema>;

/** Lo que el arranque necesita para validar el bloque `senses.obs`. */
export const obsSenseSpec: SenseSettingsSpec<ObsSenseSettings> = {
  id: 'obs',
  source: 'local',
  own: ObsSenseSettingsSchema,
};

const BAD_READING = 'OBS dio una lectura que no vale';

export class ObsSense implements ISense {
  readonly id = obsSenseSpec.id;
  readonly source = obsSenseSpec.source;
  readonly scope = 'public';
  readonly facts: SenseFactsSpec;

  private readonly scenes = new Map<string, string>();
  private readonly watchesSource: boolean;

  constructor(
    settings: ObsSenseSettings,
    private readonly reader: ObsReader,
  ) {
    // Una copia: si alguien cambia los ajustes después, la declaración no se mueve.
    for (const [key, { name }] of Object.entries(settings.scenes)) this.scenes.set(key, name);
    this.watchesSource = settings.shiro_audio_source !== undefined;
    this.facts = {
      streaming: { type: 'boolean' },
      /** El nombre que el dueño dio a la escena que se ve. */
      scene: { type: 'enum', values: [...new Set(this.scenes.values()), OTHER_SCENE, NO_SCENE] },
      // Solo se declara si el dueño dijo qué fuente mirar.
      ...(this.watchesSource ? { shiro_muted: { type: 'boolean' } } : {}),
    };
  }

  async start(signal: AbortSignal): Promise<void> {
    await this.reader.start(signal);
  }

  async read(signal: AbortSignal): Promise<SenseFacts> {
    const reading: unknown = await this.reader.read(signal);
    if (typeof reading !== 'object' || reading === null || Array.isArray(reading)) {
      throw new Error(BAD_READING);
    }
    const { open, streaming, scene, sourceMuted } = reading as Record<string, unknown>;
    if (open === false) {
      // Sin OBS no hay directo ni fuente que silenciar.
      return {
        streaming: false,
        scene: NO_SCENE,
        ...(this.watchesSource ? { shiro_muted: false } : {}),
      };
    }
    if (open !== true || typeof streaming !== 'boolean' || typeof scene !== 'string') {
      throw new Error(BAD_READING);
    }
    if (!this.watchesSource) {
      return { streaming, scene: this.scenes.get(scene) ?? OTHER_SCENE };
    }
    // Sin saber si está silenciada no hay lectura, tampoco de lo demás: es por
    // donde el dueño la calla. Pasa si la fuente no existe en OBS con ese nombre.
    if (typeof sourceMuted !== 'boolean') {
      throw new Error('OBS no dijo si la fuente de audio de Shiro está silenciada');
    }
    return { streaming, scene: this.scenes.get(scene) ?? OTHER_SCENE, shiro_muted: sourceMuted };
  }

  async stop(): Promise<void> {
    await this.reader.stop();
  }
}
