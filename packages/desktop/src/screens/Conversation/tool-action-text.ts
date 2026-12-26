/**
 * Lo que Shiro hizo con una herramienta, contado por ella en una línea
 * (`docs/design/propuesta-rediseno-escritorio.md`, §7). El servidor manda la
 * herramienta, sobre qué fue y cómo acabó; las palabras se ponen aquí.
 */

import type { ToolReport } from '@proyecto-shiro/core';

interface Wording {
  done: string;
  /** Para cuando no llegó a hacerlo: «Quise …», «Intenté …». */
  infinitive: string;
  /** Lo que se dice en lugar del asunto si el informe no lo trae. */
  something?: string;
}

const WORDINGS: Partial<Record<string, Wording>> = {
  'fs:read': { done: 'Leí', infinitive: 'leer', something: 'un archivo' },
  'fs:list': {
    done: 'Miré qué hay en',
    infinitive: 'mirar qué hay en',
    something: 'una carpeta',
  },
  'fs:write': { done: 'Escribí', infinitive: 'escribir', something: 'un archivo' },
  'fs:delete': { done: 'Borré', infinitive: 'borrar', something: 'un archivo' },
  'shell:exec': { done: 'Ejecuté', infinitive: 'ejecutar', something: 'una orden' },
  'reminders:create': {
    done: 'Apunté un recordatorio',
    infinitive: 'apuntar un recordatorio',
  },
  'reminders:list': { done: 'Miré tus recordatorios', infinitive: 'mirar tus recordatorios' },
  'reminders:cancel': { done: 'Quité un recordatorio', infinitive: 'quitar un recordatorio' },
  'selfdev:propose': {
    done: 'Propuse un cambio en mi código',
    infinitive: 'proponer un cambio en mi código',
  },
  'gh:pr-create': { done: 'Abrí un pull request', infinitive: 'abrir un pull request' },
};

export interface ActionText {
  verb: string;
  /** Un dato literal: una ruta, una orden, un título. */
  subject?: string;
  note?: string;
}

export function describeAction(report: ToolReport): ActionText {
  const known = WORDINGS[report.toolId];
  // Una herramienta de un servidor más nuevo: se dice cuál, sin inventar qué hizo.
  const { done, infinitive, something } = known ?? {
    done: 'Usé',
    infinitive: 'usar',
    something: '',
  };
  const subject = known === undefined ? report.toolId : report.subject;

  let verb = done;
  let note = report.approved === true ? 'con tu permiso' : undefined;
  if (report.approved === false) {
    verb = `Quise ${infinitive}`;
    note = 'no tuve tu permiso';
  } else if (!report.ok) {
    verb = `Intenté ${infinitive}`;
    note = 'no salió';
  }

  if (subject === undefined && something !== undefined) verb = `${verb} ${something}`;
  // «Leí a.txt», pero «Apunté un recordatorio: llamar al taller».
  if (subject !== undefined && something === undefined) verb = `${verb}:`;
  return {
    verb,
    ...(subject === undefined ? {} : { subject }),
    ...(note === undefined ? {} : { note }),
  };
}
