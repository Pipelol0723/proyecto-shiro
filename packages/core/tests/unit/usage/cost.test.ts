import { describe, expect, it } from 'vitest';
import { estimateLLMCost, estimateTTSCost } from '../../../src/usage/cost.js';
import type { UsagePrices } from '../../../src/usage/prices.js';

const prices: UsagePrices = {
  llm: {
    'claude-sonnet': { input_usd_per_mtok: 2, output_usd_per_mtok: 10 },
    'claude-sonnet-4-6': { input_usd_per_mtok: 3, output_usd_per_mtok: 15 },
  },
  tts: {
    elevenlabs: { usd_per_1k_chars: 0.08 },
    gemini: { usd_per_minute: 0.0135 },
    both: { usd_per_1k_chars: 0.08, usd_per_minute: 0.0135 },
    empty: {},
  },
};

describe('estimateLLMCost', () => {
  const usage = {
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    inputTokens: 2_000_000,
    outputTokens: 1_000_000,
  };

  it.each(['claude-sonnet-4-6', 'claude-sonnet-4-6-20260115'])(
    'usa la coincidencia más específica para %s',
    (model) => {
      expect(estimateLLMCost({ ...usage, model }, prices)).toEqual({ usd: 21, priced: true });
    },
  );

  it.each(['otro-modelo', 'constructor'])('marca %s como modelo sin precio', (model) => {
    expect(estimateLLMCost({ ...usage, model }, prices)).toEqual({ usd: 0, priced: false });
  });

  it('Ollama es gratuito aunque el modelo figure en la tabla', () => {
    expect(estimateLLMCost({ ...usage, provider: 'ollama' }, prices)).toEqual({
      usd: 0,
      priced: true,
    });
  });

  it.each([-1, NaN, Infinity])('cuenta %s como cero tokens', (count) => {
    expect(estimateLLMCost({ ...usage, inputTokens: count, outputTokens: count }, prices)).toEqual({
      usd: 0,
      priced: true,
    });
  });
});

describe('estimateTTSCost', () => {
  const characters = 1500;

  it.each([
    ['elevenlabs', undefined, 0.12],
    ['gemini', 30, 0.00675],
    ['both', 30, 0.12675],
    ['both', undefined, 0.12],
    ['gemini', 0, 0],
    ['system', undefined, 0],
  ])('estima la voz de %s con %s segundos', (provider, seconds, usd) => {
    const estimate = estimateTTSCost({ provider, characters, seconds }, prices);
    expect(estimate.priced).toBe(true);
    expect(estimate.usd).toBeCloseTo(usd, 10);
  });

  it.each(['unknown', 'constructor', 'gemini', 'empty'])(
    'marca %s como voz sin precio aplicable cuando faltan los segundos',
    (provider) => {
      expect(estimateTTSCost({ provider, characters }, prices)).toEqual({ usd: 0, priced: false });
    },
  );

  it.each([-1, NaN, Infinity])('cuenta %s como cero caracteres y segundos', (count) => {
    expect(
      estimateTTSCost({ provider: 'both', characters: count, seconds: count }, prices),
    ).toEqual({
      usd: 0,
      priced: true,
    });
  });
});
