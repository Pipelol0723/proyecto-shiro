import { describe, expect, it } from 'vitest';
import { ModulesConfigSchema } from '../../../src/config/schemas.js';

function baseConfig(tts: Record<string, unknown>) {
  const slot = (active: string): Record<string, unknown> => ({ active });
  return {
    version: 1,
    modules: {
      llm: { local: slot('OllamaLLM'), cloud: slot('AnthropicLLM') },
      router: slot('HybridRouter'),
      stt: slot('WhisperSTT'),
      tts,
      memory: slot('MemoryManager'),
      avatar: slot('Live2DAvatar'),
    },
    character: { file: 'config/characters/default.yaml' },
  };
}

describe('ModulesConfigSchema · slot tts', () => {
  it('conserva providers en el slot tts', () => {
    const result = ModulesConfigSchema.safeParse(
      baseConfig({
        active: 'ElevenLabsTTS',
        fallback_chain: ['SystemTTS'],
        providers: { ElevenLabsTTS: { voice_id: 'abc' } },
      }),
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.modules.tts.providers?.ElevenLabsTTS).toEqual({ voice_id: 'abc' });
  });

  it('acepta un slot sin providers', () => {
    const result = ModulesConfigSchema.safeParse(
      baseConfig({ active: 'ElevenLabsTTS', fallback_chain: ['SystemTTS'] }),
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.modules.tts.providers).toBeUndefined();
  });
});

describe('ModulesConfigSchema · precios e iniciativa', () => {
  const base = baseConfig({ active: 'SystemTTS' });

  it.each([{}, { usage: {}, initiative: {} }])('aplica los valores por defecto a %j', (blocks) => {
    const config = ModulesConfigSchema.parse({ ...base, ...blocks });
    expect(config.usage.prices).toEqual({ llm: {}, tts: {} });
    expect(config.initiative.monthly_cap_usd).toBe(10);
  });

  it.each([
    { llm: { model: { input_usd_per_mtok: -1, output_usd_per_mtok: 0 } } },
    { tts: { gemini: { usd_per_minute: -1 } } },
    { tts: { elevenlabs: { usd_per_1k_chars: Infinity } } },
    { checked_on: '05/12/2026' },
    { llm: { '': { input_usd_per_mtok: 1, output_usd_per_mtok: 1 } } },
  ])('rechaza una tabla de precios inválida', (prices) => {
    expect(ModulesConfigSchema.safeParse({ ...base, usage: { prices } }).success).toBe(false);
  });

  it.each([-1, Infinity])('rechaza un tope mensual de %s', (monthly_cap_usd) => {
    const result = ModulesConfigSchema.safeParse({ ...base, initiative: { monthly_cap_usd } });
    expect(result.success).toBe(false);
  });

  it('acepta y conserva ajustes futuros de iniciativa', () => {
    const initiative = { monthly_cap_usd: 20, future_setting: true };
    expect(ModulesConfigSchema.parse({ ...base, initiative }).initiative).toEqual(initiative);
  });
});

describe('ModulesConfigSchema · sentidos', () => {
  const base = baseConfig({ active: 'SystemTTS' });

  it('deja pasar el bloque senses tal cual: lo valida parseSensesConfig', () => {
    const senses = { computer: { enabled: true } };
    expect(ModulesConfigSchema.parse({ ...base, senses }).senses).toEqual(senses);
  });

  it.each([undefined, null])('acepta el bloque senses en %j', (senses) => {
    expect(ModulesConfigSchema.safeParse({ ...base, senses }).success).toBe(true);
  });
});

describe('ModulesConfigSchema · avisos', () => {
  const base = baseConfig({ active: 'SystemTTS' });

  it('deja pasar el bloque notices tal cual: lo valida parseNoticesConfig', () => {
    const notices = { desktop: { min_importance: 'high' } };
    expect(ModulesConfigSchema.parse({ ...base, notices }).notices).toEqual(notices);
  });

  it.each([undefined, null])('acepta el bloque notices en %j', (notices) => {
    expect(ModulesConfigSchema.safeParse({ ...base, notices }).success).toBe(true);
  });
});

describe('ModulesConfigSchema · directos', () => {
  const base = baseConfig({ active: 'SystemTTS' });

  it('deja pasar el bloque live tal cual: lo valida parseLiveConfig', () => {
    const live = { enabled: true, twitch: { enabled: true, channel: 'un_canal' } };
    expect(ModulesConfigSchema.parse({ ...base, live }).live).toEqual(live);
  });

  it.each([undefined, null])('acepta el bloque live en %j', (live) => {
    expect(ModulesConfigSchema.safeParse({ ...base, live }).success).toBe(true);
  });
});
