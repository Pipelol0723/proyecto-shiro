/** Dónde corre el cliente: en el navegador, en Tauri de desarrollo o instalado. */

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** La app instalada trae su propio servidor, con su memoria aparte de la de desarrollo. */
export function isInstalledApp(): boolean {
  return import.meta.env.PROD && isTauri();
}
