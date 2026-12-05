import type { LLMCallUsage, TTSCallUsage } from '../types/usage.js';
import type { UsagePrices } from './prices.js';

export interface CostEstimate {
  /** Dólares estimados. Cero si no hay precio. */
  usd: number;
  /** `false` si la llamada es de pago y la tabla no tiene su precio. */
  priced: boolean;
}

// Los proveedores locales son gratuitos aunque se cuente su consumo.
const FREE_PROVIDERS = { llm: 'ollama', tts: 'system' } as const;

function validCount(value = 0): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function findLLMPrice(model: string, prices: UsagePrices['llm']) {
  if (Object.hasOwn(prices, model)) return prices[model];

  // El proveedor puede devolver un identificador con sufijo de versión o fecha.
  let longestPrefix: string | undefined;
  for (const key of Object.keys(prices)) {
    if (
      model.startsWith(key) &&
      (longestPrefix === undefined || key.length > longestPrefix.length)
    ) {
      longestPrefix = key;
    }
  }
  return longestPrefix === undefined ? undefined : prices[longestPrefix];
}

export function estimateLLMCost(usage: LLMCallUsage, prices: UsagePrices): CostEstimate {
  if (usage.provider === FREE_PROVIDERS.llm) return { usd: 0, priced: true };

  const price = findLLMPrice(usage.model, prices.llm);
  if (!price) return { usd: 0, priced: false };

  const inputUsd = (validCount(usage.inputTokens) / 1e6) * price.input_usd_per_mtok;
  const outputUsd = (validCount(usage.outputTokens) / 1e6) * price.output_usd_per_mtok;
  return { usd: inputUsd + outputUsd, priced: true };
}

export function estimateTTSCost(usage: TTSCallUsage, prices: UsagePrices): CostEstimate {
  if (usage.provider === FREE_PROVIDERS.tts) return { usd: 0, priced: true };
  if (!Object.hasOwn(prices.tts, usage.provider)) return { usd: 0, priced: false };

  const price = prices.tts[usage.provider];
  const characterRate = price?.usd_per_1k_chars;
  const minuteRate = usage.seconds === undefined ? undefined : price?.usd_per_minute;
  if (characterRate === undefined && minuteRate === undefined) return { usd: 0, priced: false };

  const characterUsd = (validCount(usage.characters) / 1000) * (characterRate ?? 0);
  const audioUsd = (validCount(usage.seconds) / 60) * (minuteRate ?? 0);
  return { usd: characterUsd + audioUsd, priced: true };
}
