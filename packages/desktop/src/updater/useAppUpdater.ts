/**
 * useAppUpdater — comprueba si hay una versión nueva del binario y, si el
 * usuario acepta, la descarga, instala y reinicia la app (ADR 0024 §4).
 *
 * Usa `@tauri-apps/plugin-updater` (que consulta el feed firmado de
 * GitHub Releases) + `@tauri-apps/plugin-process` para el relaunch.
 *
 * **No-op fuera de Tauri**: en `npm run dev` (navegador puro) no hay
 * runtime de Tauri, así que el hook detecta el entorno y se queda en
 * fase `unsupported` sin importar los módulos del plugin (los `import()`
 * son dinámicos y solo se evalúan dentro del binario). Así el bundle web
 * nunca toca APIs nativas.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Update } from '@tauri-apps/plugin-updater';
import { isTauri } from '../tauri';

export type UpdaterPhase =
  | 'unsupported' // no estamos en Tauri (dev web)
  | 'checking' // consultando el feed
  | 'none' // al día, no hay update (o el check falló silenciosamente)
  | 'available' // hay update, esperando decisión del usuario
  | 'downloading' // descargando/instalando
  | 'error'; // falló la instalación de una update que el usuario aceptó

export interface AvailableUpdate {
  version: string;
  notes: string | undefined;
}

export interface UseAppUpdaterResult {
  phase: UpdaterPhase;
  update: AvailableUpdate | null;
  /** Lo que dijo el instalador al fallar, tal cual. */
  failure: string | null;
  /** Descarga, instala y reinicia. Vale en `available` y, para reintentar, en `error`. */
  install: () => void;
  /** Oculta el aviso de esta sesión (no vuelve a molestar hasta reabrir). */
  dismiss: () => void;
}

export function useAppUpdater(): UseAppUpdaterResult {
  const [phase, setPhase] = useState<UpdaterPhase>(isTauri() ? 'checking' : 'unsupported');
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const updateRef = useRef<Update | null>(null);
  const installed = useRef(false);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    void (async () => {
      try {
        const { check } = await import('@tauri-apps/plugin-updater');
        const found = await check();
        if (cancelled) return;
        if (found === null) {
          setPhase('none');
          return;
        }
        updateRef.current = found;
        setUpdate({ version: found.version, notes: found.body ?? undefined });
        setPhase('available');
      } catch {
        // Un check fallido NO es un error visible: lo más común es que aún
        // no haya ningún release publicado (el feed `latest.json` da 404) o
        // que no haya red. En ambos casos no hay nada que el usuario pueda
        // "reintentar", así que resolvemos en silencio (`none`) en vez de
        // alarmar. El aviso de error queda reservado a un fallo de
        // instalación de una update que el usuario sí aceptó.
        if (cancelled) return;
        setPhase('none');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const install = useCallback(() => {
    const found = updateRef.current;
    if (found === null) return;
    setPhase('downloading');
    setFailure(null);
    void (async () => {
      try {
        // Si lo que falló fue el reinicio, no se instala otra vez.
        if (!installed.current) await found.downloadAndInstall();
        installed.current = true;
        // Reinicia para arrancar en la versión nueva. `relaunch` no
        // retorna (el proceso se reemplaza); el catch cubre el caso raro.
        const { relaunch } = await import('@tauri-apps/plugin-process');
        await relaunch();
      } catch (error) {
        setFailure(error instanceof Error ? error.message : String(error));
        setPhase('error');
      }
    })();
  }, []);

  const dismiss = useCallback(() => {
    setPhase('none');
  }, []);

  return { phase, update, failure, install, dismiss };
}
