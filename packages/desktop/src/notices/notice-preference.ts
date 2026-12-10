/**
 * Guarda en cada copia de la app si el dueño quiere recibir avisos del sistema.
 */

const STORAGE_KEY = 'shiro:notices:desktop';

export function readNoticesEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeNoticesEnabled(value: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // El almacenamiento puede estar deshabilitado en esta copia de la app.
  }
}
