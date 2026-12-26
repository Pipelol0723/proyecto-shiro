/**
 * Los destinos de la app y los apartados de cada uno (RD-2).
 *
 * Tres destinos: hablar con Shiro, quién es ella y cómo va todo por debajo.
 * Lo comparten la barra lateral, la cabecera y las pantallas.
 */

export type ScreenId = 'chat' | 'shiro' | 'system';

export interface ScreenDef {
  id: ScreenId;
  label: string;
}

export const SCREENS: readonly ScreenDef[] = [
  { id: 'chat', label: 'Conversación' },
  { id: 'shiro', label: 'Shiro' },
  { id: 'system', label: 'Sistema' },
] as const;

/** Un apartado dentro de un destino. */
export interface TabDef<T extends string = string> {
  id: T;
  label: string;
}

export type ShiroTabId = 'profile' | 'look';

export const SHIRO_TABS: readonly TabDef<ShiroTabId>[] = [
  { id: 'profile', label: 'Ficha' },
  { id: 'look', label: 'Aspecto' },
] as const;

export type SystemTabId = 'status' | 'keys' | 'settings';

export const SYSTEM_TABS: readonly TabDef<SystemTabId>[] = [
  { id: 'status', label: 'Estado' },
  { id: 'keys', label: 'Claves' },
  { id: 'settings', label: 'Módulos y ajustes' },
] as const;
