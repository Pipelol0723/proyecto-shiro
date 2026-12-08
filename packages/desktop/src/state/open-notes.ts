import { NOTE_KINDS, type Note } from '@proyecto-shiro/core';

/** Comprueba los campos del anuncio que usa la lista de apuntes. */
export function readOpenNotes(value: unknown): Note[] | undefined {
  if (!Array.isArray(value)) return undefined;

  return value.filter((entry: unknown): entry is Note => {
    if (typeof entry !== 'object' || entry === null) return false;
    const { id, text, kind, state, yearly, dueOn } = entry as Record<string, unknown>;
    return (
      typeof id === 'string' &&
      id.length > 0 &&
      typeof text === 'string' &&
      text.length > 0 &&
      NOTE_KINDS.some((allowed) => kind === allowed) &&
      state === 'open' &&
      typeof yearly === 'boolean' &&
      (dueOn === undefined || typeof dueOn === 'string')
    );
  });
}
