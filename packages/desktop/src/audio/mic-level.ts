/** Cómo de alto entra la voz, para el medidor del escenario. */

/** Por debajo, silencio; por encima, a tope. En decibelios respecto al máximo. */
const SILENCE_DB = -50;
const LOUD_DB = -10;

/** De 0 a 1, el volumen de un trozo de audio PCM de 16 bits. */
export function micLevel(chunk: ArrayBuffer): number {
  const samples = new Int16Array(chunk, 0, Math.floor(chunk.byteLength / 2));
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  if (sum === 0) return 0;
  const rms = Math.sqrt(sum / samples.length) / 32_768;
  const level = (20 * Math.log10(rms) - SILENCE_DB) / (LOUD_DB - SILENCE_DB);
  return Math.min(1, Math.max(0, level));
}
