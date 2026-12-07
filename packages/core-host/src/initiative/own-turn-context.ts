/**
 * Los datos de un turno propio (ADR 0036 §7): qué lo disparó y lo último que
 * Shiro dijo por su cuenta, para que no se repita. También le recuerda que
 * puede callar.
 *
 * Van con el contexto del turno, no en el prompt del personaje: los monta el
 * servidor y cambian en cada turno. Los pendientes, que el ADR pone en este
 * mismo bloque, llegan con los encargos, en IN-6.
 */

import { isOwnTurnEntry, isReminderEntry } from '@proyecto-shiro/core';
import type { MemoryEntry, SpontaneousKind } from '@proyecto-shiro/core';

/** Cuántos comentarios propios se le recuerdan al modelo. */
export const OWN_COMMENTS_LIMIT = 3;

/** Lo que el modelo recibe como mensaje en un turno propio: nadie le ha escrito. */
export const OWN_TURN_PROMPT =
  '(Nadie te ha escrito: este turno lo abres tú. Lee «Turno propio» en el contexto.)';

export const TRIGGER_REASONS: Record<SpontaneousKind, string> = {
  greeting: 'el usuario acaba de abrir la app',
  return: 'el usuario vuelve tras un rato sin estar',
  silence: 'hace rato que nadie dice nada',
};

/**
 * Los textos de lo último que Shiro dijo por su cuenta, del más antiguo al más
 * reciente. Un recordatorio no cuenta: lo dijo porque se lo pidieron.
 */
export function lastOwnComments(recent: readonly MemoryEntry[]): string[] {
  return recent
    .filter((entry) => isOwnTurnEntry(entry) && !isReminderEntry(entry))
    .slice(-OWN_COMMENTS_LIMIT)
    .map((entry) => entry.text);
}

/** El bloque de datos de un turno propio (ADR 0036 §7). */
export function formatOwnTurn({
  kind,
  ownComments,
}: {
  kind: SpontaneousKind;
  ownComments: readonly string[];
}): string {
  const lines = [
    'Turno propio (lo abres tú; nadie te ha escrito):',
    `- Motivo: ${TRIGGER_REASONS[kind]}.`,
  ];
  if (ownComments.length > 0) {
    const quoted = ownComments.map((comment) => `«${comment}»`).join('; ');
    lines.push(`- Lo último que dijiste por tu cuenta: ${quoted}.`);
  }
  lines.push(
    '- Si ahora no tienes nada que merezca la pena decir, calla: responde con "silent" en true y deja "text" vacío.',
    '- Si hablas, sé breve y no repitas lo que ya dijiste por tu cuenta.',
  );
  return lines.join('\n');
}
