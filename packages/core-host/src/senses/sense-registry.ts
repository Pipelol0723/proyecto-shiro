/**
 * Los sentidos que el servidor conoce (ADR 0038 §9): los que el bloque
 * `senses:` puede nombrar y cómo se crea cada uno con sus ajustes.
 *
 * Añadir un sentido es añadirlo aquí. Uno apagado no se crea: no carga nada
 * ni le pregunta nada al sistema.
 */
import {
  ComputerSense,
  computerSenseSpec,
  parseSensesConfig,
  type ComputerReader,
  type SenseSettingsSpec,
} from '@proyecto-shiro/core/node';
import type { SenseEntry } from './sense-hub.js';
import { createWindowsComputerReader } from './windows-computer-reader.js';

/** Los sentidos registrados. Un bloque de `senses:` con otro nombre es un error. */
export const SENSE_SPECS: readonly SenseSettingsSpec[] = [computerSenseSpec];

export interface BuildSensesOptions {
  /** Para los tests. Sin él, el lector de Windows. */
  computerReader?: ComputerReader;
}

/**
 * Valida el bloque `senses:` y crea los sentidos encendidos, cada uno con su
 * cadencia. Lanza `SensesConfigError` si el bloque no encaja: el servidor no
 * arranca con una errata que deje encendido lo que el dueño quiso apagar.
 */
export function buildSenses(raw: unknown, options: BuildSensesOptions = {}): SenseEntry[] {
  const settings = parseSensesConfig(raw, SENSE_SPECS);
  const entries: SenseEntry[] = [];

  const computer = settings.get(computerSenseSpec);
  if (computer.enabled) {
    const reader = options.computerReader ?? createWindowsComputerReader();
    entries.push({
      sense: new ComputerSense(computer.own, reader),
      everyMs: computer.every_seconds * 1000,
      inContext: computer.in_context,
    });
  }

  return entries;
}
