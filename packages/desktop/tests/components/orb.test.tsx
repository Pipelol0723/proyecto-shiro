/**
 * El orbe del canon (RD-3, ADR 0009): blanco, con la emoción en la intensidad
 * y el pulso, y con el azul del pelo mientras suena la voz.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMOTIONS, type Emotion } from '@proyecto-shiro/core';
import { Orb } from '../../src/components/Orb';
import { EMOTION_GLOW, orbGlow, type GlowPattern } from '../../src/components/Orb/glow';
import { SRC, readCss } from '../themes/tokens';

const EXPRESSIONS = resolve(
  __dirname,
  '../../../../docs/design/shiro-design-master/expressions.json',
);

/** Cómo llama el canon a cada pulso. */
const CANON_PATTERN: Record<GlowPattern, string> = {
  steady: 'fijo',
  flash: 'destello corto al entrar',
  pulse: 'pulso lento',
  spike: 'pico breve y vuelta a 1.0',
  drowsy: 'pulso muy lento',
};

function canonGlow(): Map<string, { level: number; pattern: string }> {
  const file = JSON.parse(readFileSync(EXPRESSIONS, 'utf8')) as {
    expressions: Record<
      string,
      { emotion: string | null; glow: { level: number; pattern: string } }
    >;
  };
  return new Map(
    Object.values(file.expressions).flatMap((e) =>
      e.emotion === null ? [] : [[e.emotion, e.glow] as const],
    ),
  );
}

describe('brillo de cada emoción', () => {
  it.each([...EMOTIONS])('«%s» brilla como dice expressions.json', (emotion) => {
    const canon = canonGlow().get(emotion);
    const { level, peak, pattern } = EMOTION_GLOW[emotion];
    expect(canon, `expressions.json no tiene ${emotion}`).toBeDefined();
    expect(CANON_PATTERN[pattern]).toBe(canon?.pattern);
    // El pico es el valor del canon; de ahí vuelve al reposo.
    expect(pattern === 'spike' ? peak : level).toBe(canon?.level);
    if (pattern === 'spike') expect(level).toBe(1);
  });
});

describe('orbGlow', () => {
  it('lo que hace Shiro manda sobre su emoción', () => {
    expect(orbGlow('listening', 'somnolienta')).toMatchObject({ level: 1.2, pattern: 'steady' });
    expect(orbGlow('thinking', 'molesta')).toMatchObject({ level: 0.9, pattern: 'pulse' });
    expect(orbGlow('waking', 'feliz')).toMatchObject({ level: 0.35, pattern: 'steady' });
    expect(orbGlow('offline', 'feliz')).toMatchObject({ level: 0.2, pattern: 'steady' });
  });

  it('en reposo y al hablar manda la emoción', () => {
    expect(orbGlow('idle', 'vulnerable').level).toBe(0.6);
    expect(orbGlow('speaking', 'sorprendida')).toMatchObject({ peak: 1.3, pattern: 'spike' });
  });

  it('sin oído brilla menos, pero no sube a quien ya brillaba poco', () => {
    expect(orbGlow('idle', 'feliz', true).level).toBe(0.8);
    expect(orbGlow('idle', 'somnolienta', true).level).toBe(0.4);
  });
});

it('una emoción que no conoce (un servidor de otra versión) brilla como en neutral', () => {
  expect(orbGlow('speaking', 'eufórica' as Emotion)).toEqual(EMOTION_GLOW.neutral);
});

describe('<Orb />', () => {
  it.each([
    [{}, 'Shiro, en reposo'],
    [{ thinking: true }, 'Shiro, pensando'],
    [{ thinking: true, speaking: true }, 'Shiro, hablando'],
    [{ speaking: true, listening: true }, 'Shiro, escuchando'],
    [{ speaking: true, presence: 'offline' }, 'Shiro, sin conexión'],
    [{ presence: 'waking' }, 'Shiro, arrancando'],
    [{ presence: 'deaf' }, 'Shiro, en reposo'],
  ] as const)('con %o se llama «%s»', (props, name) => {
    render(<Orb {...props} />);
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(name);
  });

  it('pinta la intensidad y el pulso de su emoción', () => {
    render(<Orb emotion="somnolienta" size={300} />);
    const orb = screen.getByRole('img');
    expect(orb.dataset).toMatchObject({ emotion: 'somnolienta', glow: 'drowsy', state: 'idle' });
    expect(orb.style.getPropertyValue('--orb-level')).toBe('0.4');
    expect(orb.style.getPropertyValue('--orb-size')).toBe('300px');
  });
});

describe('el azul al hablar', () => {
  let volume = 0;
  let frame: FrameRequestCallback | null = null;

  beforeEach(() => {
    volume = 0;
    frame = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frame = cb;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    vi.stubGlobal(
      'AudioContext',
      class {
        destination = {};
        createMediaElementSource = (): object => ({ connect: () => undefined });
        createAnalyser = (): object => ({
          fftSize: 256,
          frequencyBinCount: 8,
          getByteFrequencyData: (data: Uint8Array) => data.fill(volume),
          connect: () => undefined,
        });
        resume = (): Promise<void> => Promise.resolve();
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const voice = (): number =>
    Number(screen.getByRole('img').style.getPropertyValue('--orb-voice') || '0');

  function frames(n: number): void {
    act(() => {
      for (let i = 0; i < n; i += 1) frame?.(0);
    });
  }

  it('sigue el volumen de la voz que suena y se va cuando termina', () => {
    const audio = document.createElement('audio');
    const { rerender } = render(<Orb speaking audioElement={audio} />);
    frames(10);
    expect(voice()).toBe(0);

    volume = 200;
    frames(10);
    expect(voice()).toBeGreaterThan(0.5);

    rerender(<Orb audioElement={null} />);
    expect(voice()).toBe(0);
  });

  it('un cambio de emoción a media frase no borra lo que la voz lleva puesto', () => {
    const audio = document.createElement('audio');
    volume = 200;
    const { rerender } = render(<Orb speaking audioElement={audio} emotion="neutral" />);
    frames(10);
    const before = voice();
    rerender(<Orb speaking audioElement={audio} emotion="feliz" />);
    expect(voice()).toBe(before);
  });
});

describe('antes de que suene la voz', () => {
  const voiced = (): string | undefined => screen.getByRole('img').dataset.voiced;

  it('no hay azul: ni silenciada, ni mientras el audio carga o se queda sin datos', () => {
    const { rerender } = render(<Orb speaking audioElement={null} />);
    expect(voiced()).toBe('false');
    const audio = document.createElement('audio');
    rerender(<Orb speaking audioElement={audio} />);
    expect(voiced()).toBe('false');

    fireEvent.playing(audio);
    expect(voiced()).toBe('true');
    fireEvent.waiting(audio);
    expect(voiced()).toBe('false');
    fireEvent.playing(audio);

    // La frase siguiente vuelve a esperar a su voz.
    rerender(<Orb speaking audioElement={document.createElement('audio')} />);
    expect(voiced()).toBe('false');
  });

  it('si el orbe aparece con la frase a medias, ya está azul', () => {
    const audio = document.createElement('audio');
    Object.defineProperties(audio, { paused: { value: false }, currentTime: { value: 2 } });
    render(<Orb speaking audioElement={audio} />);
    expect(voiced()).toBe('true');
  });
});

describe('la hoja del orbe', () => {
  const CSS = readCss(resolve(SRC, 'components/Orb/Orb.module.css'));

  it('mientras suena la voz siempre hay azul, aunque no se pueda medir', () => {
    expect(CSS).toMatch(
      /\.orb\[data-state='speaking'\]\[data-voiced='true'\] \.voice \{\s*opacity: calc\(0\.3 \+ 0\.7 \* var\(--orb-voice\)\);/,
    );
  });

  it('con «reducir movimiento» el azul se queda quieto y el núcleo no crece', () => {
    const reduced = CSS.slice(CSS.indexOf('prefers-reduced-motion'));
    expect(reduced).toMatch(/\.core \{\s*transform: none;/);
    expect(reduced).toMatch(
      /\.orb\[data-state='speaking'\]\[data-voiced='true'\] \.voice \{\s*opacity: 0\.8;/,
    );
  });
});
