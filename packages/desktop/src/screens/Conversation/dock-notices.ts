/**
 * Qué dice cada aviso de la zona de actividad (RD-5): el cambio propio de
 * Shiro, una versión nueva y la copia de su memoria. Aquí están las palabras y
 * lo que se puede hacer; de pintarlos se ocupa `NoticeDock`.
 */

import type { BackupAge } from '@proyecto-shiro/core';
import type { SelfDevPhase, UseSelfDevStatusResult } from '../../state/useSelfDevStatus';
import type { UseAppUpdaterResult } from '../../updater/useAppUpdater';

export interface DockNotice {
  id: 'self-dev' | 'update' | 'backup';
  mark: 'busy' | 'news' | 'partial' | 'down';
  title: string;
  text: string;
  /** Por dónde va, si son varios pasos. */
  step?: { current: number; label: string };
  /** Por qué no salió, en palabras del servidor. */
  detail?: string;
  /** Algo literal: una orden, una rama o el error del instalador. */
  code?: string;
  actions: DockAction[];
}

export type DockAction =
  | { kind: 'do'; label: string; onClick: () => void; primary?: boolean }
  | { kind: 'link'; label: string; href: string }
  | { kind: 'copy'; label: string; text: string };

export const SELF_DEV_STEPS = 5;

const STEPS: Record<SelfDevPhase, { current: number; label: string }> = {
  setup: { current: 1, label: 'Preparo mi copia del código' },
  generating: { current: 2, label: 'Escribo el cambio' },
  eval: { current: 3, label: 'Paso las comprobaciones' },
  fixing: { current: 4, label: 'Corrijo lo que ha fallado' },
  pr: { current: 5, label: 'Abro el PR, si me das permiso' },
  done: { current: 5, label: 'Termino' },
};

export function selfDevNotice({
  session,
  result,
  dismiss,
}: UseSelfDevStatusResult): DockNotice | undefined {
  const id = 'self-dev';
  const close: DockAction = { kind: 'do', label: 'Cerrar', onClick: dismiss };
  if (session !== null) {
    const { topic, phase, message, lost } = session;
    if (lost) {
      return {
        id,
        mark: 'partial',
        title: 'Cambio propio sin noticias',
        text: `Se cortó la conexión mientras estaba con «${topic}». No sé si sigue en marcha.`,
        actions: [close],
      };
    }
    const { current, label } = STEPS[phase];
    return {
      id,
      mark: 'busy',
      title: 'Cambio propio en curso',
      text: `Estoy con «${topic}».`,
      step: { current, label: message ? `${label} · ${message}` : label },
      actions: [],
    };
  }
  if (result === null) return undefined;
  const { topic, ok, prUrl, branch, reason } = result;
  if (!ok) {
    return {
      id,
      mark: 'down',
      title: 'Cambio propio sin terminar',
      text: `He dejado «${topic}» a medias.`,
      detail: reason ?? 'No sé por qué.',
      actions: [close],
    };
  }
  return {
    id,
    mark: 'news',
    title: 'Cambio propio listo',
    text: `He abierto el PR de «${topic}». Revísalo: fusionarlo es cosa tuya.`,
    ...(prUrl === undefined && branch !== undefined && { code: branch }),
    actions:
      prUrl === undefined ? [close] : [{ kind: 'link', label: 'Ver el PR', href: prUrl }, close],
  };
}

export function updateNotice({
  phase,
  update,
  failure,
  install,
  dismiss,
}: UseAppUpdaterResult): DockNotice | undefined {
  if (update === null) return undefined;
  const id = 'update';
  const title = `Versión ${update.version}`;
  const later: DockAction = { kind: 'do', label: 'Luego', onClick: dismiss };
  switch (phase) {
    case 'available':
      return {
        id,
        mark: 'news',
        title,
        text: 'Hay una versión nueva. Para ponerla tengo que reiniciarme.',
        actions: [
          { kind: 'do', label: 'Actualizar y reiniciar', onClick: install, primary: true },
          later,
        ],
      };
    case 'downloading':
      return {
        id,
        mark: 'busy',
        title,
        text: 'La estoy instalando. Al terminar me reinicio.',
        actions: [],
      };
    case 'error':
      return {
        id,
        mark: 'down',
        title: 'No pude actualizarme',
        text: `Algo falló al pasar a la ${update.version}. Sigo con la de antes.`,
        ...(failure !== null && { code: failure }),
        actions: [{ kind: 'do', label: 'Reintentar', onClick: install }, later],
      };
    default:
      return undefined;
  }
}

/**
 * `age` es `null` si aún no hay informe del servidor. La app instalada y la de
 * desarrollo tienen memorias distintas: la orden de una no copia la otra.
 */
export function backupNotice(
  age: BackupAge | null,
  installed: boolean,
  putOff: () => void,
): DockNotice | undefined {
  if (age === null || age.state === 'fresh') return undefined;
  const why = {
    none: () =>
      'No tengo anotada ninguna copia de mi memoria. Sin una, si este equipo falla la pierdo entera.',
    stale: (days: number) =>
      `Hace ${String(days)} días que no hay copia de mi memoria. Yo no lo dejaría.`,
    future: () => 'La última copia de mi memoria tiene una fecha del futuro. Revisa el reloj.',
  };
  const command = installed ? 'npm run backup -- -Installed' : 'npm run backup';
  return {
    id: 'backup',
    mark: 'partial',
    title: age.state === 'none' ? 'Sin copia' : 'Copia atrasada',
    text: `${age.state === 'stale' ? why.stale(age.days) : why[age.state]()} Se hace en la carpeta del proyecto; RESTORE.md cuenta cómo.`,
    code: command,
    actions: [
      { kind: 'copy', label: 'Copiar la orden', text: command },
      { kind: 'do', label: 'Luego', onClick: putOff },
    ],
  };
}
