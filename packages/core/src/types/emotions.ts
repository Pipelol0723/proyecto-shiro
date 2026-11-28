/**
 * Emociones reconocidas por el companion.
 *
 * Cada personaje (en `src/character/characters/<nombre>.yaml`) mapea
 * estas emociones a parámetros concretos del TTS (estabilidad, estilo),
 * a expresiones del avatar (idle, smirk, thinking, etc.) y a una frase que
 * le dice al modelo cuándo usar cada una.
 *
 * Son las nueve de la biblia del personaje (`docs/design/shiro-character-bible.md`,
 * §6): las cinco primeras desde el principio y las cuatro últimas desde el
 * 2026-11-28 (nota de esa fecha en el ADR 0014). La regla: solo entran al
 * enum si al menos un personaje las usa activamente.
 *
 * `asleep` (dormida) y `yawn` (bostezo) son caras del avatar, no emociones:
 * las pide la presencia o un gesto, no la respuesta del modelo.
 *
 * Si añades una emoción aquí, el archivo del personaje activo debe
 * mapearla en `emotions:` o el AvatarModule cae a `idle` por defecto. Los
 * mapas `Record<Emotion, …>` del cliente dejan de compilar hasta que la
 * incluyes: es a propósito.
 */
export type Emotion =
  | 'neutral'
  | 'divertida'
  | 'pensativa'
  | 'molesta'
  | 'vulnerable'
  | 'sorprendida'
  | 'feliz'
  | 'avergonzada'
  | 'somnolienta';

/**
 * Lista runtime de emociones válidas. Útil para validar inputs externos
 * (p. ej. respuesta del LLM clasificando emoción) sin caer en `as Emotion`.
 */
export const EMOTIONS: readonly Emotion[] = [
  'neutral',
  'divertida',
  'pensativa',
  'molesta',
  'vulnerable',
  'sorprendida',
  'feliz',
  'avergonzada',
  'somnolienta',
] as const;

export function isEmotion(value: unknown): value is Emotion {
  return typeof value === 'string' && (EMOTIONS as readonly string[]).includes(value);
}
