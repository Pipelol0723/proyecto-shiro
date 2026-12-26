/**
 * Cuándo la copia de seguridad de la memoria está atrasada (P-11a). El servidor
 * lo dice en el log al arrancar y la app, en su zona de actividad: la regla es
 * una y vive aquí; cada uno pone sus palabras.
 */

import type { LastBackupInfo } from '../types/index.js';

/** Días sin copia a partir de los que se avisa. */
export const BACKUP_WARN_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

export type BackupAge =
  | { state: 'fresh' }
  | { state: 'stale'; days: number }
  /** La fecha anotada es del futuro. */
  | { state: 'future' }
  | { state: 'none' };

/** Días enteros desde esa fecha; negativos si no ha llegado. */
export function daysSince(iso: string, now: Date): number {
  return Math.floor((now.getTime() - Date.parse(iso)) / DAY_MS);
}

export function backupAge(info: LastBackupInfo | undefined, now: Date): BackupAge {
  if (info === undefined) return { state: 'none' };
  const days = daysSince(info.at, now);
  // Un día de margen para relojes desajustados. Más allá, la fecha no se cree:
  // una anotación del mes que viene callaría el aviso hasta entonces.
  if (days < -1) return { state: 'future' };
  return days >= BACKUP_WARN_DAYS ? { state: 'stale', days } : { state: 'fresh' };
}
