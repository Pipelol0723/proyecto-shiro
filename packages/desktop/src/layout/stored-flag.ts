/** Un sí o un no de la disposición de la app, guardado en cada copia (`shiro:layout:*`). */

export function readFlag(key: string, fallback: boolean): boolean {
  try {
    const stored = window.localStorage.getItem(`shiro:layout:${key}`);
    return stored === null ? fallback : stored === 'true';
  } catch {
    return fallback;
  }
}

export function writeFlag(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(`shiro:layout:${key}`, value ? 'true' : 'false');
  } catch {
    // El almacenamiento puede estar deshabilitado en esta copia de la app.
  }
}
