/**
 * Los avisos de la zona de actividad. Se monta por encima de las pantallas: ni
 * una sesión de self-dev ni una descarga pueden olvidarse al cambiar de destino.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backupAge, type SystemHealthReport } from '@proyecto-shiro/core';
import { useSelfDevStatus } from '../../state/useSelfDevStatus';
import { isInstalledApp } from '../../tauri';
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
  // «Luego» vale para la copia que había: si se hace otra, se vuelve a contar.
  const last = health?.lastBackup?.at ?? 'none';
  const [putOff, setPutOff] = useState<string | null>(null);
  const later = useCallback(() => {
    setPutOff(last);
  }, [last]);

  // Se cuenta con cada informe, no con el reloj: lo que se supo ayer de la copia
  // puede ser viejo.
  const notice = useMemo(() => {
    const age =
      health === null || putOff === last ? null : backupAge(health.lastBackup, new Date());
    return backupNotice(age, isInstalledApp(), later);
  }, [health, last, later, putOff]);

  // La copia se hace en una terminal y nadie avisa: se pregunta al volver a la
  // ventana, para que el aviso se quite solo, y al cambiar de día, por si ya
  // toca. De una en una: hasta que llega el informe no se pregunta otra vez.
  const asked = useRef(false);
  useEffect(() => {
    asked.current = false;
  }, [health]);
  const ask = useCallback(() => {
    if (asked.current) return;
    asked.current = true;
    void bus.emit('system:health-check', {});
  }, [bus]);

  const due = notice !== undefined;
  useEffect(() => {
    if (!due) return;
    window.addEventListener('focus', ask);
    return () => {
      window.removeEventListener('focus', ask);
    };
  }, [ask, due]);

  const today = useToday();
  const lastDay = useRef(today);
  useEffect(() => {
    if (lastDay.current === today) return;
    lastDay.current = today;
    ask();
  }, [ask, today]);

  return notice;
}
