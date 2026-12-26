import { describe, expect, it } from 'vitest';
import { micLevel } from '../../src/audio/mic-level';

const tone = (peak: number): ArrayBuffer =>
  Int16Array.from({ length: 4000 }, (_, i) => Math.sin(i / 5) * peak).buffer;

describe('micLevel', () => {
  it('va de 0 en silencio a 1 a voz en grito', () => {
    expect(micLevel(new Int16Array(4000).buffer)).toBe(0);
    expect(micLevel(tone(30))).toBe(0);
    expect(micLevel(tone(32_000))).toBe(1);
  });

  it('una voz normal queda por el medio, y más alto sube', () => {
    const quiet = micLevel(tone(1000));
    const normal = micLevel(tone(4000));
    expect(quiet).toBeGreaterThan(0.2);
    expect(normal).toBeGreaterThan(quiet);
    expect(normal).toBeLessThan(0.9);
  });

  it('un trozo vacío no suena, y de uno impar se ignora el byte suelto', () => {
    expect(micLevel(new ArrayBuffer(0))).toBe(0);
    expect(micLevel(new Uint8Array([0, 0, 3]).buffer)).toBe(0);
  });
});
