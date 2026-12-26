/**
 * Guarda en cada copia de la app si el menú está oculto.
 */

const STORAGE_KEY = 'shiro:layout:menu-hidden';

export function readMenuHidden(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeMenuHidden(value: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, value ? 'true' : 'false');
  } catch {
    // El almacenamiento puede estar deshabilitado en esta copia de la app.
  }
}
