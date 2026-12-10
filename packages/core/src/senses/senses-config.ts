/**
 * El bloque `senses:` de la configuración, entero (ADR 0038 §9).
 *
 * Cada sentido registrado tiene su sub-bloque, con tres ajustes comunes
 * (`enabled`, `in_context` y `every_seconds`) y los suyos propios. Es
 * estricto, como `initiative:`: una clave que no existe o un sentido sin
 * registrar son un error y no se ignoran, porque una errata dejaría encendido
 * un sentido que el dueño quiso apagar, o saliendo hacia un modelo lo que
 * quiso dejar solo en las reglas.
 *
 * Todos vienen apagados. Solo se encienden aquí, en el archivo, mientras el
 * bus no tenga token.
 */

import { z } from 'zod';
import { SENSE_MIN_INTERVAL_SECONDS, type SenseSource } from '../types/senses.js';

/** Lo que hace falta saber de un sentido registrado para validar su bloque. */
export interface SenseSettingsSpec<Own = unknown> {
  /** El nombre del sentido: la clave de su bloque. */
  id: string;
  /** Fija cada cuánto se le puede preguntar, como muy seguido. */
  source: SenseSource;
  /**
   * Cada cuántos segundos se le pregunta si el dueño no dice otra cosa.
   * Sin él, el mínimo de su `source`.
   */
  everySeconds?: number;
  /**
   * Sus ajustes propios, sin los comunes. Estricto y con valor de partida en
   * todo: un bloque que solo diga `enabled: true` tiene que valer.
   */
  own: z.ZodType<Own>;
}

/** Los ajustes de un sentido, ya validados. */
export interface SenseSettings<Own = unknown> {
  enabled: boolean;
  /** `false`: sus datos no llegan a ningún modelo ni motivan disparos. */
  in_context: boolean;
  every_seconds: number;
  own: Own;
}

export interface SensesSettings {
  /** Los ajustes de un sentido de los que se registraron al validar. */
  get<Own>(spec: SenseSettingsSpec<Own>): SenseSettings<Own>;
}

export class SensesConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SensesConfigError';
  }
}

const COMMON_KEYS: ReadonlySet<string> = new Set(['enabled', 'in_context', 'every_seconds']);

function commonSchema({ source, everySeconds }: SenseSettingsSpec) {
  const min = SENSE_MIN_INTERVAL_SECONDS[source];
  return z.strictObject({
    enabled: z.boolean().default(false),
    in_context: z.boolean().default(true),
    // El mínimo de la fuente pone el límite (§7).
    every_seconds: z
      .number()
      .min(min)
      .default(everySeconds ?? min),
  });
}

function isBlock(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function problemsOf(id: string, error: z.ZodError): string[] {
  return error.issues.flatMap((issue) => {
    const path = [id, ...issue.path];
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => `${[...path, key].join('.')}: ${issue.message}`);
    }
    return `${path.join('.')}: ${issue.message}`;
  });
}

/** Un fallo de quien escribe el sentido, no del dueño: se ve al arrancar. */
function assertUsable(spec: SenseSettingsSpec): void {
  const { everySeconds } = spec;
  if (
    everySeconds !== undefined &&
    (!Number.isFinite(everySeconds) || everySeconds < SENSE_MIN_INTERVAL_SECONDS[spec.source])
  ) {
    throw new Error(`el sentido ${spec.id} tiene una cadencia de partida por debajo del mínimo`);
  }
  if (!spec.own.safeParse({}).success) {
    throw new Error(`el sentido ${spec.id} tiene ajustes propios sin valor de partida`);
  }
  if (spec.own.safeParse({ 'una clave que no existe': true }).success) {
    throw new Error(`los ajustes propios del sentido ${spec.id} no son estrictos`);
  }
}

/**
 * Valida el bloque `senses:` contra los sentidos registrados y aplica los
 * valores de partida. Si algo no encaja, lanza con todos los problemas juntos.
 */
export function parseSensesConfig(
  raw: unknown,
  registered: readonly SenseSettingsSpec[],
): SensesSettings {
  const specs = new Map<string, SenseSettingsSpec>();
  for (const spec of registered) {
    if (specs.has(spec.id)) throw new Error(`el sentido ${spec.id} está registrado dos veces`);
    assertUsable(spec);
    specs.set(spec.id, spec);
  }

  // Un bloque con todo comentado llega como `null`: es un bloque vacío.
  const block = raw ?? {};
  if (!isBlock(block)) {
    throw new SensesConfigError('config senses inválida — <raíz>: tiene que ser un bloque');
  }
  const known =
    specs.size === 0 ? 'no hay ninguno' : `los que hay: ${[...specs.keys()].join(', ')}`;
  const problems = Object.keys(block)
    .filter((id) => !specs.has(id))
    .map((id) => `${id}: no hay ningún sentido con ese nombre (${known})`);

  const parsed = new Map<string, SenseSettings>();
  for (const spec of specs.values()) {
    const senseBlock = (Object.hasOwn(block, spec.id) ? block[spec.id] : undefined) ?? {};
    if (!isBlock(senseBlock)) {
      problems.push(`${spec.id}: tiene que ser un bloque de ajustes`);
      continue;
    }
    // Con `fromEntries`, una clave `__proto__` escrita en el archivo sigue
    // siendo una clave más y el esquema la rechaza. Asignándola se perdería.
    const entries = Object.entries(senseBlock);
    const common = Object.fromEntries(entries.filter(([key]) => COMMON_KEYS.has(key)));
    const own = Object.fromEntries(entries.filter(([key]) => !COMMON_KEYS.has(key)));
    const commonResult = commonSchema(spec).safeParse(common);
    const ownResult = spec.own.safeParse(own);
    if (!commonResult.success) problems.push(...problemsOf(spec.id, commonResult.error));
    if (!ownResult.success) problems.push(...problemsOf(spec.id, ownResult.error));
    if (commonResult.success && ownResult.success) {
      parsed.set(spec.id, { ...commonResult.data, own: ownResult.data });
    }
  }
  if (problems.length > 0) {
    throw new SensesConfigError(`config senses inválida — ${problems.join('; ')}`);
  }

  return {
    get<Own>(spec: SenseSettingsSpec<Own>): SenseSettings<Own> {
      const settings = parsed.get(spec.id);
      if (specs.get(spec.id) !== spec || settings === undefined) {
        throw new Error(`el sentido ${spec.id} no se registró al validar la configuración`);
      }
      // Lo validó el esquema de este mismo `spec`: su tipo es `Own`.
      return settings as SenseSettings<Own>;
    },
  };
}
