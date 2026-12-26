/**
 * La actualización de la app. En el navegador no se toca nada nativo; dentro de
 * Tauri, con los plugins de mentira, se sigue desde el aviso hasta el reinicio.
 * La instalación de verdad solo se puede ver con el binario (ADR 0024 §4).
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAppUpdater } from '../../src/updater/useAppUpdater';

const tauri = vi.hoisted(() => ({
  check: vi.fn(),
  relaunch: vi.fn(() => Promise.resolve()),
  downloadAndInstall: vi.fn(() => Promise.resolve()),
}));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: tauri.check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: tauri.relaunch }));

beforeEach(() => {
  vi.clearAllMocks();
  tauri.check.mockResolvedValue({
    version: '0.3.0',
    downloadAndInstall: tauri.downloadAndInstall,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('en el navegador ni pregunta', () => {
  const { result } = renderHook(() => useAppUpdater());
  expect(result.current.phase).toBe('unsupported');
  expect(tauri.check).not.toHaveBeenCalled();
});

it('dentro de la app dice qué versión hay, la instala y reinicia', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  const { result } = renderHook(() => useAppUpdater());
  await waitFor(() => {
    expect(result.current.phase).toBe('available');
  });
  expect(result.current.update?.version).toBe('0.3.0');

  act(() => {
    result.current.install();
  });
  expect(result.current.phase).toBe('downloading');
  await waitFor(() => {
    expect(tauri.relaunch).toHaveBeenCalledTimes(1);
  });
});

it('si falla, guarda lo que dijo el instalador y se puede volver a probar', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  // Tauri rechaza con el texto suelto, no con un `Error`.
  tauri.downloadAndInstall.mockRejectedValueOnce('firma no válida');
  const { result } = renderHook(() => useAppUpdater());
  await waitFor(() => {
    expect(result.current.phase).toBe('available');
  });
  act(() => {
    result.current.install();
  });
  await waitFor(() => {
    expect(result.current.phase).toBe('error');
  });
  expect(result.current.failure).toBe('firma no válida');

  act(() => {
    result.current.install();
  });
  expect(result.current).toMatchObject({ phase: 'downloading', failure: null });
  await waitFor(() => {
    expect(tauri.relaunch).toHaveBeenCalledTimes(1);
  });
});

it('si lo que falla es el reinicio, reintentar no la instala otra vez', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  tauri.relaunch.mockRejectedValueOnce(new Error('no pude reiniciar'));
  const { result } = renderHook(() => useAppUpdater());
  await waitFor(() => {
    expect(result.current.phase).toBe('available');
  });
  act(() => {
    result.current.install();
  });
  await waitFor(() => {
    expect(result.current.failure).toBe('no pude reiniciar');
  });
  act(() => {
    result.current.install();
  });
  await waitFor(() => {
    expect(tauri.relaunch).toHaveBeenCalledTimes(2);
  });
  expect(tauri.downloadAndInstall).toHaveBeenCalledTimes(1);
});
