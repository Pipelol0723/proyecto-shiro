/**
 * Los avisos de la zona de actividad. Se monta por encima de las pantallas: ni
 * una sesión de self-dev ni una descarga pueden olvidarse al cambiar de destino.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { backupAge, type SystemHealthReport } from '@proyecto-shiro/core';
import { useSelfDevStatus } from '../../state/useSelfDevStatus';
import { useAppUpdater } from '../../updater/useAppUpdater';
import { useBus } from '../../use-bus';
import { backupNotice, selfDevNotice, updateNotice, type DockNotice } from './dock-notices';
import { useToday } from './use-today';

export function useDockNotices(health: SystemHealthReport | null): readonly DockNotice[] {
  const { session, result, dismiss: closeSelfDev } = useSelfDevStatus();
  const { phase, update, failure, install, dismiss: skipUpdate } = useAppUpdater();
  const backup = useBackupNotice(health);

  return useMemo(
    () =>
      [
        selfDevNotice({ session, result, dismiss: closeSelfDev }),
        updateNotice({ phase, update, failure, install, dismiss: skipUpdate }),
        backup,
      ].filter((notice) => notice !== undefined),
    [session, result, closeSelfDev, phase, update, failure, install, skipUpdate, backup],
  );
}

function useBackupNotice(health: SystemHealthReport | null): DockNotice | undefined {
  const bus = useBus();
  // Con la app abierta, la copia se va atrasando sin que llegue otro informe.
  const today = useToday();
  // «Luego» vale para la copia que había: si se hace otra, se vuelve a contar.
  const last = health?.lastBackup?.at ?? 'none';
  const [putOff, setPutOff] = useState<string | null>(null);
  const later = useCallback(() => {
    setPutOff(last);
  }, [last]);

  const lastBackup = health?.lastBackup;
  const known = health !== null && putOff !== last;
  const notice = useMemo(
    () => backupNotice(known ? backupAge(lastBackup, new Date()) : null, later),
    // `today` no se lee: al cambiar de día se cuenta otra vez.
    [known, lastBackup, later, today],
  );

  // La copia se hace en una terminal y nadie avisa: al volver a la ventana se
  // pregunta, para que el aviso se quite solo.
  const due = notice !== undefined;
  useEffect(() => {
    if (!due) return;
    const ask = (): void => {
      void bus.emit('system:health-check', {});
    };
    window.addEventListener('focus', ask);
    return () => {
      window.removeEventListener('focus', ask);
    };
  }, [bus, due]);

  return notice;
}
