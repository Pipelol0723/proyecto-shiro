/**
 * Tests del lip-sync: la función pura `computeMouthOpen` y el wiring del
 * hook `useLipSync` (con `AudioContext` fake y `requestAnimationFrame`
 * stubbeado, ya que jsdom no tiene Web Audio ni rAF real).
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeMouthOpen, useLipSync } from '../../src/components/Avatar/useLipSync';

// ─── Fakes de Web Audio ──────────────────────────────────────────────

interface FakeContext {
  sources: number;
  level: number;
  createMediaElementSource: (element?: object) => { connect: () => void };
  createAnalyser: () => {
    fftSize: number;
    frequencyBinCount: number;
    getByteFrequencyData: (a: Uint8Array) => void;
    connect: () => void;
  };
  destination: object;
  resume: () => Promise<void>;
}

function makeFakeContext(level = 200): FakeContext {
  const ctx: FakeContext = {
    sources: 0,
    level,
    createMediaElementSource: () => {
      ctx.sources++;
      return { connect: () => undefined };
    },
    createAnalyser: () => ({
      fftSize: 256,
      frequencyBinCount: 128,
      getByteFrequencyData: (a: Uint8Array) => a.fill(ctx.level),
      connect: () => undefined,
    }),
    destination: {},
    resume: () => Promise.resolve(),
  };
  return ctx;
}

function asContextFactory(ctx: FakeContext): () => AudioContext {
  return () => ctx as unknown as AudioContext;
}

function fakeAudio(): HTMLAudioElement {
  return {} as unknown as HTMLAudioElement;
}

// requestAnimationFrame controlable a mano.
let rafCb: FrameRequestCallback | null = null;

beforeEach(() => {
  rafCb = null;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback): number => {
    rafCb = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function tick(n: number): void {
  act(() => {
    for (let i = 0; i < n; i++) rafCb?.(0);
  });
}

// ─── computeMouthOpen (pura) ─────────────────────────────────────────

describe('computeMouthOpen', () => {
  it('0 para array vacío', () => {
    expect(computeMouthOpen(new Uint8Array(0))).toBe(0);
  });

  it('0 en silencio', () => {
    expect(computeMouthOpen(new Uint8Array(128))).toBe(0);
  });

  it('llega a 1 con energía máxima y gain 1', () => {
    expect(computeMouthOpen(new Uint8Array(128).fill(255), 1)).toBeCloseTo(1, 5);
  });

  it('clampa a 1 con gain alto', () => {
    expect(computeMouthOpen(new Uint8Array(128).fill(255), 5)).toBe(1);
  });

  it('crece con el nivel de energía', () => {
    const quiet = computeMouthOpen(new Uint8Array(128).fill(40), 1);
    const loud = computeMouthOpen(new Uint8Array(128).fill(200), 1);
    expect(loud).toBeGreaterThan(quiet);
  });
});

// ─── useLipSync (wiring) ─────────────────────────────────────────────

describe('useLipSync', () => {
  it('crea el source y escribe mouthOpen > 0 mientras suena el audio', () => {
    const ctx = makeFakeContext(200);
    const values: number[] = [];
    renderHook(() =>
      useLipSync({
        audioElement: fakeAudio(),
        setMouthOpen: (v: number) => {
          values.push(v);
        },
        smoothing: 1,
        audioContextFactory: asContextFactory(ctx),
      }),
    );

    expect(ctx.sources).toBe(1);
    tick(3);
    expect(values.length).toBeGreaterThan(0);
    expect(values.at(-1)).toBeGreaterThan(0);
  });

  it('otro motor que hereda el mismo <audio> sigue moviendo la boca', () => {
    // Como la Web Audio de verdad: un elemento solo se deja conectar una vez
    // en toda su vida, sea cual sea el contexto. Pasa cuando un motor del
    // avatar falla ya montado y otro toma el relevo con la misma voz sonando.
    const connected = new WeakSet<object>();
    const strictContext = (level: number): FakeContext => {
      const ctx = makeFakeContext(level);
      ctx.createMediaElementSource = (element?: object) => {
        if (element === undefined || connected.has(element)) {
          throw new DOMException('ya está conectado', 'InvalidStateError');
        }
        connected.add(element);
        ctx.sources++;
        return { connect: () => undefined };
      };
      return ctx;
    };
    const audio = fakeAudio();
    const mount = (ctx: FakeContext, values: number[]): (() => void) =>
      renderHook(() => {
        useLipSync({
          audioElement: audio,
          setMouthOpen: (v: number) => {
            values.push(v);
          },
          smoothing: 1,
          audioContextFactory: asContextFactory(ctx),
        });
      }).unmount;

    const first: number[] = [];
    const unmountFirst = mount(strictContext(200), first);
    tick(2);
    expect(first.at(-1)).toBeGreaterThan(0);
    unmountFirst();

    const second: number[] = [];
    mount(strictContext(200), second);
    tick(2);
    expect(second.at(-1)).toBeGreaterThan(0);
  });

  it('no recrea el MediaElementSource para el mismo elemento (StrictMode-safe)', () => {
    const ctx = makeFakeContext();
    const audio = fakeAudio();
    const noop = (): void => undefined;
    const { rerender } = renderHook(
      (props: Parameters<typeof useLipSync>[0]) => {
        useLipSync(props);
      },
      {
        initialProps: {
          audioElement: audio,
          setMouthOpen: noop,
          audioContextFactory: asContextFactory(ctx),
        },
      },
    );

    rerender({
      audioElement: audio,
      setMouthOpen: noop,
      audioContextFactory: asContextFactory(ctx),
    });

    expect(ctx.sources).toBe(1);
  });

  it('sin fábrica propia, todos los usos comparten un solo AudioContext', () => {
    const created = vi.fn();
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          created();
          return makeFakeContext();
        }
      },
    );
    const setMouthOpen = (): void => undefined;
    for (const audioElement of [fakeAudio(), fakeAudio(), fakeAudio()]) {
      renderHook(() => {
        useLipSync({ audioElement, setMouthOpen });
      }).unmount();
    }
    expect(created).toHaveBeenCalledTimes(1);
  });

  it('cierra la boca (0) al desmontar', () => {
    const ctx = makeFakeContext(200);
    const values: number[] = [];
    const { unmount } = renderHook(() =>
      useLipSync({
        audioElement: fakeAudio(),
        setMouthOpen: (v: number) => {
          values.push(v);
        },
        smoothing: 1,
        audioContextFactory: asContextFactory(ctx),
      }),
    );

    tick(2);
    unmount();
    expect(values.at(-1)).toBe(0);
  });

  it('audioElement null: cierra la boca y no crea source', () => {
    const ctx = makeFakeContext();
    const values: number[] = [];
    renderHook(() =>
      useLipSync({
        audioElement: null,
        setMouthOpen: (v: number) => {
          values.push(v);
        },
        audioContextFactory: asContextFactory(ctx),
      }),
    );

    expect(ctx.sources).toBe(0);
    expect(values).toContain(0);
  });

  it('enabled=false: no crea source y cierra la boca', () => {
    const ctx = makeFakeContext();
    const values: number[] = [];
    renderHook(() =>
      useLipSync({
        audioElement: fakeAudio(),
        setMouthOpen: (v: number) => {
          values.push(v);
        },
        enabled: false,
        audioContextFactory: asContextFactory(ctx),
      }),
    );

    expect(ctx.sources).toBe(0);
    expect(values).toContain(0);
  });
});
