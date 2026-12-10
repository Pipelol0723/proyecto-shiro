/**
 * El sentido del equipo (SE-1, ADR 0038): qué programa tiene delante el dueño
 * y si está tocando el teclado o el ratón.
 *
 * Del sistema solo salen dos cosas: el ejecutable de la ventana que está
 * delante y cuánto hace de la última pulsación o movimiento. Nunca el título
 * de la ventana, lo que hay en ella ni qué se pulsó.
 *
 * El ejecutable tampoco sale de aquí. Se busca en la tabla del dueño, que le
 * da el nombre que Shiro dice y una clase; lo que no está en la tabla es
 * «otro programa», sin nombre (ADR 0038 §3). Por eso el dato es de lista
 * cerrada: sus valores son los nombres que el dueño escribió.
 */

import { z } from 'zod';
import type { ISense } from '../../interfaces/ISense.js';
import type { SenseSettingsSpec } from '../../senses/senses-config.js';
import type { SenseFacts, SenseFactsSpec } from '../../types/senses.js';

/** Las clases de programa, de lista cerrada. */
export const PROGRAM_KINDS = ['work', 'game', 'call', 'video', 'other'] as const;
export type ProgramKind = (typeof PROGRAM_KINDS)[number];

/** Un programa que no está en la tabla. */
export const OTHER_PROGRAM = 'other';
/** No hay ninguna ventana delante. */
export const NO_PROGRAM = 'none';

/** Lo que se lee del sistema. */
export interface ComputerReading {
  /**
   * El ejecutable de la ventana que está delante. `undefined` si no hay
   * ninguna; un texto vacío si la hay pero el sistema no deja ver de qué
   * programa es (uno con más permisos que Shiro, por ejemplo).
   */
  executable: string | undefined;
  /** Milisegundos desde la última pulsación o movimiento. */
  idleMs: number;
}

/**
 * Quien lee del sistema. Cada plataforma tiene el suyo; los tests, uno de
 * mentira. Sus errores se anotan en el registro de depuración: no llevan el
 * ejecutable ni nada de la ventana.
 */
export interface ComputerReader {
  start(signal: AbortSignal): Promise<void>;
  read(signal: AbortSignal): Promise<ComputerReading>;
  stop(): Promise<void>;
}

/** Cuántos programas caben en la tabla: sus nombres van al contexto del modelo. */
export const MAX_PROGRAMS = 200;

/**
 * `C:\…\Code.exe` y `code` son el mismo programa: de una ruta solo cuenta el
 * nombre del archivo, sin mayúsculas ni `.exe`.
 */
export function normalizeExecutable(raw: string): string {
  const base = raw.slice(Math.max(raw.lastIndexOf('\\'), raw.lastIndexOf('/')) + 1);
  return base
    .trim()
    .toLowerCase()
    .replace(/\.exe$/, '')
    .trim();
}

const ProgramSchema = z.strictObject({
  /** Cómo lo dice Shiro: «Visual Studio Code», «el navegador». */
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    // Va al contexto del modelo y a la app: en una línea y sin nada que no se vea.
    .refine(
      (name) => !/[\p{C}\p{Zl}\p{Zp}]/u.test(name),
      'el nombre va en una sola línea y sin caracteres de control',
    )
    .refine((name) => name !== OTHER_PROGRAM && name !== NO_PROGRAM, 'ese nombre está reservado'),
  kind: z.enum(PROGRAM_KINDS).default('other'),
});

export const ComputerSenseSettingsSchema = z.strictObject({
  /** Minutos sin tocar el teclado ni el ratón para dar al dueño por ausente. */
  idle_after_minutes: z
    .number()
    .positive()
    .max(24 * 60)
    .default(5),
  /**
   * Los programas que Shiro puede nombrar, por ejecutable (con o sin `.exe`).
   * De una ruta solo cuenta el nombre del archivo.
   */
  programs: z
    .record(z.string(), ProgramSchema)
    .default({})
    .superRefine((programs, ctx) => {
      if (Object.keys(programs).length > MAX_PROGRAMS) {
        ctx.addIssue({
          code: 'custom',
          message: `la tabla admite ${String(MAX_PROGRAMS)} programas como mucho`,
        });
      }
      const seen = new Set<string>();
      for (const key of Object.keys(programs)) {
        const executable = normalizeExecutable(key);
        if (executable === '') {
          ctx.addIssue({ code: 'custom', path: [key], message: 'falta el ejecutable' });
        } else if (seen.has(executable)) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'el ejecutable está repetido' });
        }
        seen.add(executable);
      }
    }),
});
export type ComputerSenseSettings = z.infer<typeof ComputerSenseSettingsSchema>;

/** Lo que el arranque necesita para validar el bloque `senses.computer`. */
export const computerSenseSpec: SenseSettingsSpec<ComputerSenseSettings> = {
  id: 'computer',
  source: 'local',
  own: ComputerSenseSettingsSchema,
};

export class ComputerSense implements ISense {
  readonly id = computerSenseSpec.id;
  readonly source = computerSenseSpec.source;
  readonly scope = 'private';
  readonly facts: SenseFactsSpec;

  private readonly programs = new Map<string, { name: string; kind: ProgramKind }>();
  private readonly idleAfterMs: number;

  constructor(
    settings: ComputerSenseSettings,
    private readonly reader: ComputerReader,
  ) {
    this.idleAfterMs = settings.idle_after_minutes * 60_000;
    for (const [key, { name, kind }] of Object.entries(settings.programs)) {
      // Una copia: si alguien cambia los ajustes después, la declaración no se mueve.
      this.programs.set(normalizeExecutable(key), { name, kind });
    }
    const names = new Set([...this.programs.values()].map((program) => program.name));
    this.facts = {
      /** Tocó el teclado o el ratón hace menos de `idle_after_minutes`. */
      active: { type: 'boolean' },
      /** Minutos enteros desde la última pulsación o movimiento. */
      idle_minutes: { type: 'number' },
      /** El nombre que el dueño dio al programa que está delante. */
      program: { type: 'enum', values: [...names, OTHER_PROGRAM, NO_PROGRAM] },
      kind: { type: 'enum', values: [...PROGRAM_KINDS, NO_PROGRAM] },
    };
  }

  async start(signal: AbortSignal): Promise<void> {
    await this.reader.start(signal);
  }

  async read(signal: AbortSignal): Promise<SenseFacts> {
    const { executable, idleMs } = await this.reader.read(signal);
    if (typeof idleMs !== 'number' || !Number.isFinite(idleMs) || idleMs < 0) {
      throw new Error('el equipo dio un tiempo sin actividad que no vale');
    }
    if (executable !== undefined && typeof executable !== 'string') {
      throw new Error('el equipo dio un ejecutable que no vale');
    }
    // Una ventana cuyo programa no se deja ver es «otro programa», no «ninguna».
    const program =
      executable === undefined ? undefined : this.programs.get(normalizeExecutable(executable));
    const missing = executable === undefined ? NO_PROGRAM : OTHER_PROGRAM;
    return {
      active: idleMs < this.idleAfterMs,
      idle_minutes: Math.floor(idleMs / 60_000),
      program: program?.name ?? missing,
      kind: program?.kind ?? missing,
    };
  }

  async stop(): Promise<void> {
    await this.reader.stop();
  }
}
