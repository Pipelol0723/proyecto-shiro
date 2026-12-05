/**
 * UsageChip — etiqueta de la cabecera con el gasto estimado del mes y el tope
 * de los turnos propios de Shiro (ADR 0036 §9). Sale con el primer
 * `usage:reported`; hasta entonces no pinta nada.
 *
 * Lleva dos cifras: el total del mes (turnos del dueño, de Shiro y avisos del
 * sistema) y lo que llevan los turnos de Shiro frente a su tope. El desglose
 * va en el `title` y en el nombre accesible. Un asterisco junto al total avisa
 * de que la suma se queda corta: faltan precios o alguna anotación se perdió.
 */

import { formatUsd } from './formatUsd';
import { useUsageReport } from './useUsageReport';
import styles from './UsageChip.module.css';

export function UsageChip(): JSX.Element | null {
  const report = useUsageReport();
  if (report === null) return null;

  const { month, usd, capUsd, capReached, unpricedCalls, complete, pricesCheckedOn } = report;
  const total = formatUsd(usd.user + usd.shiro + usd.system);
  const shiro = formatUsd(usd.shiro);
  const cap = formatUsd(capUsd, true);
  const details = [
    `Mes: ${month}.`,
    `Total: ${total} USD.`,
    `Tus turnos: ${formatUsd(usd.user)} USD.`,
    `Turnos de Shiro: ${shiro} USD de ${cap} USD.`,
  ];

  if (usd.system > 0) details.push(`Avisos del sistema: ${formatUsd(usd.system)} USD.`);
  details.push(
    pricesCheckedOn !== undefined
      ? `Es una estimación con los precios comprobados el ${pricesCheckedOn}; la factura del proveedor es la que vale.`
      : 'Es una estimación; la factura del proveedor es la que vale.',
  );
  if (unpricedCalls > 0) {
    details.push(
      unpricedCalls === 1
        ? 'Falta el precio de 1 llamada: la suma se queda corta.'
        : `Faltan los precios de ${unpricedCalls} llamadas: la suma se queda corta.`,
    );
  }
  if (!complete) details.push('Alguna anotación no se pudo guardar: la suma se queda corta.');
  if (capReached) details.push('Shiro llegó a su tope de este mes.');

  const detail = details.join(' ');
  const short = unpricedCalls > 0 || !complete;
  return (
    <span
      className={capReached ? `${styles.chip} ${styles.capReached}` : styles.chip}
      role="group"
      aria-label={detail}
      title={detail}
    >
      <span aria-hidden="true">
        Mes: {total} USD{short ? '*' : ''} · Shiro {shiro} / {cap} USD
      </span>
    </span>
  );
}
