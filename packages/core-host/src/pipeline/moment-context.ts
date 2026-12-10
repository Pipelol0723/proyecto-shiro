/**
 * Los datos del momento que lleva cada turno (ADR 0036, §7): la fecha y la
 * hora locales y cuánto hace del último mensaje del dueño. Sin ellos el modelo
 * no sabe si es de madrugada ni si lleva tres días sin hablar con él.
 *
 * Van con el contexto del turno, no en el prompt del personaje: cambian en
 * cada turno y los monta el servidor.
 *
 * Desde SE-1 llevan también lo que los sentidos saben en ese momento (ADR
 * 0038 §5): una línea por sentido, que llega ya escrita.
 */

interface MomentOptions {
  now: Date;
  /** El mensaje anterior del dueño, no el que se está contestando. */
  lastOwnerMessageAt?: Date;
  /** Lo que cuentan los sentidos, una línea cada uno. Solo en turnos privados. */
  senses?: readonly string[];
  /** Para los tests. Sin ella, la zona horaria del servidor. */
  timeZone?: string;
}

/**
 * El bloque de texto con los datos del momento. La línea del último mensaje
 * solo sale si esa fecha existe, se puede leer y no es posterior a `now`.
 */
export function formatMoment({
  now,
  lastOwnerMessageAt,
  senses = [],
  timeZone,
}: MomentOptions): string {
  const { date, time } = formatMomentDateTime(now, timeZone);
  const lines = [
    'Datos del momento (tenlos en cuenta; no los menciones si no vienen a cuento):',
    `- Ahora: ${date}, ${time}.`,
  ];

  const elapsedMs = now.getTime() - (lastOwnerMessageAt?.getTime() ?? NaN);
  if (!Number.isNaN(elapsedMs) && elapsedMs >= 0) {
    lines.push(`- Último mensaje del usuario: hace ${formatElapsed(elapsedMs)}.`);
  }
  // Cada sentido en su renglón, aunque su texto trajera un salto.
  for (const sense of senses) {
    const line = sense.replace(/\s+/g, ' ').trim();
    if (line !== '') lines.push(`- ${line}`);
  }
  return lines.join('\n');
}

export function formatMomentDateTime(now: Date, timeZone?: string): { date: string; time: string } {
  // Las partes permiten fijar la puntuación y el separador de hora entre versiones de ICU.
  const parts = new Intl.DateTimeFormat('es-ES', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((item) => item.type === type)?.value ?? '';
  const date = `${part('weekday')}, ${part('day')} de ${part('month')} de ${part('year')}`;
  const time = `${part('hour')}:${part('minute')}`;
  return { date, time };
}

/** El tiempo transcurrido en la unidad más grande que cabe, hacia abajo. */
export function formatElapsed(elapsedMs: number): string {
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes === 0) return 'menos de un minuto';
  if (minutes < 60) return minutes === 1 ? '1 minuto' : `${String(minutes)} minutos`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hora' : `${String(hours)} horas`;

  const days = Math.floor(hours / 24);
  return days === 1 ? '1 día' : `${String(days)} días`;
}
