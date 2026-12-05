import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';
import { BusProvider } from '../../src/bus-context';
import { UsageChip } from '../../src/components/Usage';
import { formatUsd } from '../../src/components/Usage/formatUsd';
import styles from '../../src/components/Usage/UsageChip.module.css';

const REPORT: EventMap['usage:reported'] = {
  month: '2026-12',
  usd: { user: 0.3, shiro: 0, system: 0.12 },
  capUsd: 10,
  capReached: false,
  unpricedCalls: 0,
  complete: true,
};

function renderChip() {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error'),
    transports: [new InProcessTransport()],
  });
  const { container } = render(
    <BusProvider bus={bus}>
      <UsageChip />
    </BusProvider>,
  );

  return {
    container,
    emitReport: (overrides: Partial<EventMap['usage:reported']> = {}) =>
      act(async () => {
        await bus.emit('usage:reported', { ...REPORT, ...overrides });
      }),
  };
}

describe('UsageChip', () => {
  it('no pinta nada hasta recibir el primer informe', () => {
    const { container } = renderChip();
    expect(container.firstChild).toBeNull();
  });

  it('muestra la suma de los tres orígenes y actualiza el gasto y el tope con el siguiente informe', async () => {
    const { emitReport } = renderChip();
    await emitReport();
    expect(screen.getByText('Mes: 0,42 USD · Shiro 0,00 / 10 USD')).toBeDefined();

    await emitReport({ month: '2027-01', usd: { user: 1, shiro: 2, system: 0.5 }, capUsd: 12.5 });
    expect(screen.getByText('Mes: 3,50 USD · Shiro 2,00 / 12,50 USD')).toBeDefined();
    expect(screen.queryByText('Mes: 0,42 USD · Shiro 0,00 / 10 USD')).toBeNull();
    expect(screen.getByRole('group').title).toContain('Mes: 2027-01.');
  });

  it('muestra el detalle con fecha en el título y como nombre accesible', async () => {
    const { emitReport } = renderChip();
    await emitReport({ pricesCheckedOn: '2026-12-05' });

    const detail = [
      'Mes: 2026-12. Total: 0,42 USD.',
      'Tus turnos: 0,30 USD. Turnos de Shiro: 0,00 USD de 10 USD. Avisos del sistema: 0,12 USD.',
      'Es una estimación con los precios comprobados el 2026-12-05; la factura del proveedor es la que vale.',
    ].join(' ');
    expect(screen.getByRole('group', { name: detail }).title).toBe(detail);
  });

  it('omite la fecha si falta y los avisos si no tienen gasto', async () => {
    const { emitReport } = renderChip();
    await emitReport({ usd: { user: 0.42, shiro: 0, system: 0 } });

    const { title } = screen.getByRole('group');
    expect(title).toContain('Es una estimación; la factura del proveedor es la que vale.');
    expect(title).not.toContain('Avisos del sistema:');
  });

  it('marca el total con un asterisco cuando faltan precios y dice cuántas llamadas', async () => {
    const { emitReport } = renderChip();
    await emitReport({ unpricedCalls: 2 });

    expect(screen.getByText('Mes: 0,42 USD* · Shiro 0,00 / 10 USD')).toBeDefined();
    expect(screen.getByRole('group').title).toContain(
      'Faltan los precios de 2 llamadas: la suma se queda corta.',
    );

    await emitReport({ unpricedCalls: 1 });
    expect(screen.getByRole('group').title).toContain(
      'Falta el precio de 1 llamada: la suma se queda corta.',
    );
  });

  it('marca el total también cuando alguna anotación se perdió', async () => {
    const { emitReport } = renderChip();
    await emitReport({ complete: false });

    expect(screen.getByText('Mes: 0,42 USD* · Shiro 0,00 / 10 USD')).toBeDefined();
    expect(screen.getByRole('group').title).toContain(
      'Alguna anotación no se pudo guardar: la suma se queda corta.',
    );
  });

  it('aplica la clase de aviso solo al llegar al tope y lo explica en el detalle', async () => {
    const { emitReport } = renderChip();
    await emitReport();
    expect(Array.from(screen.getByRole('group').classList)).not.toContain(styles.capReached);

    await emitReport({ usd: { ...REPORT.usd, shiro: 10 }, capReached: true });
    const chip = screen.getByRole('group');
    expect(Array.from(chip.classList)).toContain(styles.capReached);
    expect(chip.title).toContain('Shiro llegó a su tope de este mes.');
  });
});

describe('formatUsd', () => {
  it.each([
    [0, '0,00'],
    [0.004, '< 0,01'],
    [0.42, '0,42'],
    [12.5, '12,50'],
  ])('formatea %s como %s', (amount, expected) => {
    expect(formatUsd(amount)).toBe(expected);
  });
});
