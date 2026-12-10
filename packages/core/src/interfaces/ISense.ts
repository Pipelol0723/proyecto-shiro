/**
 * Contrato de un sentido de fuera de la app (ADR 0038 §2): un módulo del
 * servidor que cuenta hechos de una lista cerrada que él mismo declara.
 *
 * El servidor le pregunta con `read`; el sentido no avisa. Así la cadencia, el
 * tiempo límite y la espera tras un fallo los pone el servidor una sola vez.
 *
 * Un sentido no conoce el bus, el modelo, la memoria ni a los demás sentidos.
 * No abre turnos, no llama herramientas y no emite eventos.
 */

import type { SenseFacts, SenseFactsSpec, SenseScope, SenseSource } from '../types/senses.js';

export interface ISense {
  /** Su nombre en la configuración y en los eventos: `computer`, `music`… */
  readonly id: string;
  /** De dónde lee. Fija cada cuánto se le puede preguntar. */
  readonly source: SenseSource;
  /** Lo de un sentido `private` nunca entra en un turno público. */
  readonly scope: SenseScope;
  /** La lista cerrada de lo que puede contar. Ningún dato de texto (§3). */
  readonly facts: SenseFactsSpec;
  /**
   * Abre lo que necesite. Si la señal se aborta, deshace lo que abrió y
   * falla, aunque termine tarde. Tras un fallo se le puede volver a llamar.
   */
  start(signal: AbortSignal): Promise<void>;
  /**
   * Todo lo que sabe ahora: un valor por cada dato declarado. Si la señal se
   * aborta, falla sin esperar más. Un sentido que recibe los cambios de un
   * proceso auxiliar guarda el último y lo devuelve aquí.
   */
  read(signal: AbortSignal): Promise<SenseFacts>;
  /**
   * Lo para todo, procesos y conexiones. Llamarlo dos veces, o sin haber
   * arrancado, no es un error.
   */
  stop(): Promise<void>;
}
