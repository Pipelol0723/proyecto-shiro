/** Horas y días del hilo, con el reloj y el calendario del dueño. */

import { addDays } from '@proyecto-shiro/core';

/** `21:05`. `undefined` si la fecha no se entiende. */
export function clockTime(timestamp: string): string | undefined {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return undefined;
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** «Hoy», «Ayer» o el día entero, con el año solo si es otro. Días `AAAA-MM-DD`. */
export function dayLabel(day: string, today: string): string {
  if (day === today) return 'Hoy';
  if (day === addDays(today, -1)) return 'Ayer';
  const label = new Date(`${day}T00:00:00.000Z`).toLocaleDateString('es', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}
