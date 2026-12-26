/** Cuándo una copia de la memoria está atrasada: lo miran el servidor y la app. */

import { describe, expect, it } from 'vitest';
import { BACKUP_WARN_DAYS, backupAge } from '../../../src/backup/backup-age.js';

const NOW = new Date('2026-12-26T12:00:00.000Z');
const copiedDaysAgo = (days: number) => ({
  at: new Date(NOW.getTime() - days * 86_400_000).toISOString(),
  complete: true,
  lastCompleteAt: null,
});

describe('backupAge', () => {
  it('sin ninguna copia anotada, no hay copia', () => {
    expect(backupAge(undefined, NOW)).toEqual({ state: 'none' });
  });

  it('se atrasa al llegar a los días de aviso, contados enteros', () => {
    expect(backupAge(copiedDaysAgo(BACKUP_WARN_DAYS - 0.1), NOW)).toEqual({ state: 'fresh' });
    expect(backupAge(copiedDaysAgo(BACKUP_WARN_DAYS), NOW)).toEqual({ state: 'stale', days: 14 });
    expect(backupAge(copiedDaysAgo(16.9), NOW)).toEqual({ state: 'stale', days: 16 });
  });

  it('una fecha del futuro no se cree, salvo el día de margen de un reloj desajustado', () => {
    expect(backupAge(copiedDaysAgo(-1), NOW)).toEqual({ state: 'fresh' });
    expect(backupAge(copiedDaysAgo(-30), NOW)).toEqual({ state: 'future' });
  });
});
