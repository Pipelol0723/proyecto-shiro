/**
 * Por qué un modelo no pudo contestar (`llm:failed`).
 *
 * El servidor manda solo el motivo, de una lista cerrada; lo que se le dice
 * a la persona se escribe aquí, en primera persona y con lo que puede hacer.
 * Es solo la causa: si al final contestó con otro modelo o no, lo dice la fila
 * del hilo (`thread-view.ts`). Ver las notas del 2026-11-14 y del 2026-12-25 en
 * ADR 0016.
 */

import type { TurnFailureReason } from '@proyecto-shiro/core';
import type { TurnFailure } from './companion-reducer';

const CLOUD_TEXT: Record<TurnFailureReason, string> = {
  'missing-key': 'No tengo clave para el modelo de la nube.',
  auth: 'La nube rechazó mi clave: puede estar mal escrita o caducada.',
  quota: 'La nube dice que llegué al límite de uso o que no queda saldo.',
  unavailable: 'No pude conectar con el modelo de la nube.',
  timeout: 'El modelo de la nube tardó demasiado en contestar.',
  'model-missing': 'La nube no conoce el modelo que tengo configurado.',
  empty: 'El modelo de la nube contestó sin texto: la respuesta llegó vacía o cortada.',
  unknown: 'El modelo de la nube falló.',
};

/**
 * El servidor anuncia con el nivel local todo lo que no es un fallo de la
 * nube: el modelo local, pero también el router. Sin un motivo conocido no se
 * culpa al modelo.
 */
const LOCAL_FALLBACK = 'Algo falló al preparar mi respuesta y no pude contestar.';

const LOCAL_TEXT: Partial<Record<TurnFailureReason, string>> = {
  unavailable: 'No pude hablar con Ollama. Comprueba que está abierto.',
  timeout:
    'Ollama tardó demasiado en contestar: puede estar cargando el modelo. Espera un momento y vuelve a intentarlo.',
  'model-missing':
    'A Ollama le falta el modelo que tengo configurado. Descárgalo con «ollama pull» y vuelve a intentarlo.',
  empty: 'El modelo local contestó sin texto y me quedé sin nada que decir. Vuelve a intentarlo.',
};

export function describeTurnFailure(failure: TurnFailure): string {
  if (failure.tier === 'cloud') return CLOUD_TEXT[failure.reason];
  return LOCAL_TEXT[failure.reason] ?? LOCAL_FALLBACK;
}
