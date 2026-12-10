/**
 * Sentidos de fuera de la app (ADR 0038): lo que un sentido declara que puede
 * contar y cómo se comprueba lo que cuenta.
 *
 * Un sentido no etiqueta su confianza: sale del tipo de cada dato (§3). Un sí
 * o no, un número o un valor de una lista cerrada no pueden llevar
 * instrucciones; un texto que escribió otro, sí, y por eso no se admite
 * todavía.
 */

import type { MemoryScope } from './memory-scope.js';

/** De dónde lee un sentido: del propio equipo o de un servicio de red. Fija sus límites (§7). */
export const SENSE_SOURCES = ['local', 'network'] as const;
export type SenseSource = (typeof SENSE_SOURCES)[number];

/** El ámbito de lo que cuenta un sentido (§4): el mismo par que la memoria. */
export type SenseScope = MemoryScope;

/**
 * Cómo va un sentido: `ok` (la última lectura fue buena), `unknown` (todavía
 * no hay ninguna) o `failing` (la última falló). Solo con `ok` hay datos.
 */
export const SENSE_STATUSES = ['ok', 'unknown', 'failing'] as const;
export type SenseStatus = (typeof SENSE_STATUSES)[number];

/** Cada cuántos segundos, como muy seguido, pregunta el servidor a un sentido (§7). */
export const SENSE_MIN_INTERVAL_SECONDS: Readonly<Record<SenseSource, number>> = {
  local: 5,
  network: 60,
};

/**
 * El tipo de un dato. `text` está reservado: mientras no existan las reglas
 * del contenido de terceros (IN-7), ninguna declaración puede llevar uno.
 */
export type SenseFactSpec =
  | { readonly type: 'boolean' }
  | { readonly type: 'number' }
  | { readonly type: 'enum'; readonly values: readonly string[] }
  | { readonly type: 'text' };

/** La lista cerrada de lo que un sentido puede contar: un tipo por cada dato. */
export type SenseFactsSpec = Readonly<Record<string, SenseFactSpec>>;

export type SenseFactValue = boolean | number | string;

/** Lo que un sentido sabe ahora: un valor por cada dato declarado. */
export type SenseFacts = Readonly<Record<string, SenseFactValue>>;

/** Si un dato puede llevar instrucciones de otro (`third-party`) o no (`internal`). */
export type SenseTrust = 'internal' | 'third-party';

export function senseFactTrust(spec: SenseFactSpec): SenseTrust {
  return spec.type === 'text' ? 'third-party' : 'internal';
}

const FACT_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * Por qué no se puede arrancar con esta declaración. Vacío si vale. El
 * servidor no arranca con un sentido que tenga algún problema.
 */
export function senseSpecProblems(spec: SenseFactsSpec): string[] {
  const names = Object.keys(spec);
  if (names.length === 0) return ['no declara ningún dato'];
  return names.flatMap((name) => {
    if (!FACT_NAME.test(name)) return [`${name}: el nombre solo admite minúsculas, cifras y _`];
    const fact: { type?: unknown; values?: unknown } = spec[name] ?? {};
    if (fact.type === 'boolean' || fact.type === 'number') return [];
    if (fact.type === 'text') {
      return [`${name}: los datos de texto no se admiten hasta IN-7 (ADR 0038 §3)`];
    }
    if (fact.type !== 'enum') return [`${name}: tipo desconocido`];
    if (!Array.isArray(fact.values)) return [`${name}: le falta la lista de valores`];
    // Con `Array.from`, un hueco de la lista cuenta como un valor que no es texto.
    const values: unknown[] = Array.from(fact.values);
    if (values.length === 0) return [`${name}: la lista está vacía`];
    if (values.some((value) => typeof value !== 'string' || value === '')) {
      return [`${name}: la lista solo admite textos no vacíos`];
    }
    if (new Set(values).size !== values.length) return [`${name}: la lista repite un valor`];
    return [];
  });
}

function fits(fact: SenseFactSpec, value: unknown): value is SenseFactValue {
  if (fact.type === 'boolean') return typeof value === 'boolean';
  if (fact.type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (fact.type === 'enum') return typeof value === 'string' && fact.values.includes(value);
  return false;
}

/**
 * Lo que devolvió una lectura, si encaja con la declaración: una copia con un
 * valor por cada dato declarado. `undefined` si falta un dato, sobra otro o
 * alguno no es de su tipo: esa lectura cuenta como fallida (§2).
 *
 * Compara con la declaración que recibe: quien pregunta a un sentido guarda
 * una copia de la suya al arrancar, para que no pueda cambiarla después.
 */
export function checkSenseFacts(spec: SenseFactsSpec, value: unknown): SenseFacts | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const names = Object.keys(spec);
  const facts: Record<string, SenseFactValue> = {};
  try {
    if (Object.keys(value).length !== names.length) return undefined;
    for (const name of names) {
      const fact = spec[name];
      const read: unknown = Object.hasOwn(value, name)
        ? (value as Record<string, unknown>)[name]
        : undefined;
      if (fact === undefined || !fits(fact, read)) return undefined;
      facts[name] = read;
    }
  } catch {
    // Un objeto que lanza al leerlo tampoco encaja.
    return undefined;
  }
  return facts;
}

/** Si dos lecturas dicen lo mismo. Sin datos en las dos también es lo mismo. */
export function sameSenseFacts(a: SenseFacts | undefined, b: SenseFacts | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]);
}
