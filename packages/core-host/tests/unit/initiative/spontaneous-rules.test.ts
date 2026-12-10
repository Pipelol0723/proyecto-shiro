import { describe, expect, it } from 'vitest';
import {
  MAX_UNANSWERED,
  pacedIntervalMs,
  spontaneousBlock,
  type SpontaneousSituation,
} from '../../../src/initiative/spontaneous-rules.js';

const minute = 60_000;
const hour = 60 * minute;
const ready: SpontaneousSituation = {
  presence: { connected: true, inFront: true, muted: false, composing: false },
  voicePlaying: false,
  pacing: { lastAttemptEndedAt: 0, unanswered: 0 },
  minIntervalMs: hour,
  now: hour,
};

describe('spontaneousBlock', () => {
  it('deja hablar si cumple todas las reglas, incluso sin un intento anterior', () => {
    expect(spontaneousBlock(ready)).toBeUndefined();
    expect(spontaneousBlock({ ...ready, activity: 'none' })).toBeUndefined();
    expect(spontaneousBlock({ ...ready, inCall: false })).toBeUndefined();
    expect(spontaneousBlock({ ...ready, pacing: { unanswered: 0 } })).toBeUndefined();
  });

  it.each([
    ['away', { presence: { ...ready.presence, inFront: false } }],
    ['composing', { presence: { ...ready.presence, composing: true } }],
    ['voice', { voicePlaying: true }],
    ['muted', { presence: { ...ready.presence, muted: true } }],
    ['call', { inCall: true }],
    ['activity', { activity: 'gaming' as const }],
    ['activity', { activity: 'streaming' as const }],
    ['insisting', { pacing: { unanswered: MAX_UNANSWERED } }],
    ['interval', { now: hour - minute }],
  ])('devuelve %s cuando solo falla esa condición', (reason, overrides) => {
    expect(spontaneousBlock({ ...ready, ...overrides })).toBe(reason);
  });

  it.each([
    ['away', { presence: { ...ready.presence, inFront: false }, now: hour - minute }],
    ['composing', { presence: { ...ready.presence, composing: true }, voicePlaying: true }],
    ['away', { presence: { ...ready.presence, inFront: false }, inCall: true }],
    ['muted', { presence: { ...ready.presence, muted: true }, inCall: true }],
    ['call', { inCall: true, activity: 'streaming' as const, now: hour - minute }],
    [
      'insisting',
      { pacing: { lastAttemptEndedAt: 0, unanswered: MAX_UNANSWERED }, now: hour - minute },
    ],
  ])('da prioridad a %s si fallan varias condiciones', (reason, overrides) => {
    expect(spontaneousBlock({ ...ready, ...overrides })).toBe(reason);
  });

  it.each([
    [0, 60],
    [1, 120],
    [2, 240],
  ])('con %i turnos sin respuesta espera %i minutos', (unanswered, minutes) => {
    const pacing = { lastAttemptEndedAt: 0, unanswered };
    expect(spontaneousBlock({ ...ready, pacing, now: (minutes - 1) * minute })).toBe('interval');
    expect(spontaneousBlock({ ...ready, pacing, now: minutes * minute })).toBeUndefined();
  });

  it('tras tres turnos sin respuesta bloquea aunque hayan pasado días', () => {
    const pacing = { lastAttemptEndedAt: 0, unanswered: 3 };
    expect(spontaneousBlock({ ...ready, pacing, now: 7 * 24 * hour })).toBe('insisting');
  });

  it('ignora un intento que quedó fechado en el futuro', () => {
    const pacing = { lastAttemptEndedAt: ready.now + minute, unanswered: 0 };
    expect(spontaneousBlock({ ...ready, pacing })).toBeUndefined();
  });
});

describe('pacedIntervalMs', () => {
  it.each([
    [0, 1],
    [1, 2],
    [2, 4],
    [-1, 1],
    [1.5, 1],
    [99, 8],
  ])('con una cuenta de %s aplica un multiplicador de %s', (unanswered, multiplier) => {
    expect(pacedIntervalMs(hour, unanswered)).toBe(hour * multiplier);
  });
});
