/**
 * Formato de los importes de la etiqueta de gasto: dos decimales con coma. Un
 * gasto positivo por debajo del céntimo sale como «< 0,01», para que no parezca
 * cero. Con `compact`, un importe entero va sin decimales (el tope: «10»).
 */

const decimals = new Intl.NumberFormat('es', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const integers = new Intl.NumberFormat('es', { maximumFractionDigits: 0 });

export function formatUsd(amount: number, compact = false): string {
  if (amount > 0 && amount < 0.01) return '< 0,01';
  return (compact && Number.isInteger(amount) ? integers : decimals).format(amount);
}
