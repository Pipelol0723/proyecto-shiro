/**
 * Los datos del momento que lleva cada turno (ADR 0036, §7): la fecha y la
 * hora locales y cuánto hace del último mensaje del dueño. Sin ellos el modelo
 * no sabe si es de madrugada ni si lleva tres días sin hablar con él.
 *
 * Van con el contexto del turno, no en el prompt del personaje: cambian en
 * cada turno y los monta el servidor.
 */

interface MomentOptions {
  now: Date;
  /** El mensaje anterior del dueño, no el que se está contestando. */
  lastOwnerMessageAt?: Date;
  /** Para los tests. Sin ella, la zona horaria del servidor. */
  timeZone?: string;
}

/**
 * El bloque de texto con los datos del momento. La línea del último mensaje
 * solo sale si esa fecha existe, se puede leer y no es posterior a `now`.
 */
export function formatMoment({ now, lastOwnerMessageAt, timeZone }: MomentOptions): string {
  const { date, time } = formatMomentDateTime(now, timeZone);
  const moment =
    'Datos del momento (tenlos en cuenta; no los menciones si no vienen a cuento):\n' +
    `- Ahora: ${date}, ${time}.`;

  const elapsedMs = now.getTime() - (lastOwnerMessageAt?.getTime() ?? NaN);
  if (Number.isNaN(elapsedMs) || elapsedMs < 0) return moment;

  return `${moment}\n- Último mensaje del usuario: hace ${formatElapsed(elapsedMs)}.`;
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
function formatElapsed(elapsedMs: number): string {
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes === 0) return 'menos de un minuto';
  if (minutes < 60) return minutes === 1 ? '1 minuto' : `${String(minutes)} minutos`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hora' : `${String(hours)} horas`;

  const days = Math.floor(hours / 24);
  return days === 1 ? '1 día' : `${String(days)} días`;
}
