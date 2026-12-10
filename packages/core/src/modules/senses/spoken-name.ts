/**
 * La validación del nombre que el dueño da a un programa en sus tablas, para
 * los sentidos que nombran programas (el del equipo y el de la música).
 */

import { z } from 'zod';

/** El nombre que Shiro dice de un programa: va al contexto del modelo y a la app. */
export function spokenNameSchema(reserved: readonly string[]) {
  return z
    .string()
    .trim()
    .min(1)
    .max(40)
    .refine(
      (name) => !/[\p{C}\p{Zl}\p{Zp}]/u.test(name),
      'el nombre va en una sola línea y sin caracteres de control',
    )
    .refine((name) => !reserved.includes(name), 'ese nombre está reservado');
}
