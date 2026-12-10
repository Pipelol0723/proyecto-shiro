/**
 * La notificación del sistema, con la API web `Notification` (ADR 0036, nota
 * de SE-2). Vale en el navegador y en el binario: allí el plugin de
 * notificaciones de Tauri pone la suya en `window.Notification`, que ignora
 * lo que no conoce (`tag`, `requireInteraction`). Sin dependencias nuevas.
 *
 * `Notification` se lee en cada llamada y no al cargar el módulo: puede no
 * existir, y los tests la sustituyen.
 */

export type NotificationAccess = 'granted' | 'denied' | 'default' | 'unsupported';

export function notificationAccess(): NotificationAccess {
  return typeof globalThis.Notification === 'undefined'
    ? 'unsupported'
    : globalThis.Notification.permission;
}

export async function requestNotificationAccess(): Promise<NotificationAccess> {
  const access = notificationAccess();
  if (access !== 'default') return access;

  try {
    return await globalThis.Notification.requestPermission();
  } catch {
    return notificationAccess();
  }
}

export interface SystemNotification {
  /** Agrupa: dos avisos con el mismo id no se apilan. */
  id: string;
  title: string;
  body: string;
  /** Se queda en pantalla hasta que se cierra, donde el sistema lo permite. */
  sticky: boolean;
}

export function showSystemNotification({ id, title, body, sticky }: SystemNotification): boolean {
  if (notificationAccess() !== 'granted') return false;

  try {
    const notification = new globalThis.Notification(title, {
      body,
      tag: id,
      requireInteraction: sticky,
    });
    notification.onclick = () => {
      try {
        // En el binario puede no traer la ventana al frente: lo decide el sistema.
        window.focus();
      } catch {
        // Sin ventana que enfocar, la notificación se cierra igual.
      }
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}
