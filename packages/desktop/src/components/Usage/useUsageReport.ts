/**
 * useUsageReport — guarda el último `usage:reported` del core-host (ADR 0036
 * §9): el gasto del mes por origen y el tope de los turnos propios. El servidor
 * lo manda al conectar y tras cada turno con gasto; antes del primero es `null`.
 */

import { useState } from 'react';
import type { EventMap } from '@proyecto-shiro/core';
import { useBusEvent } from '../../use-bus';

export function useUsageReport(): EventMap['usage:reported'] | null {
  const [report, setReport] = useState<EventMap['usage:reported'] | null>(null);
  useBusEvent('usage:reported', setReport);
  return report;
}
