/** Lo que consumió una llamada a un modelo de lenguaje (ADR 0036 §9). */
export interface LLMCallUsage {
  /** Quién cobra la llamada: 'anthropic', 'ollama'. */
  provider: string;
  /** El modelo, tal como lo nombra el proveedor. */
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** Lo que consumió una síntesis de voz (ADR 0036 §9). */
export interface TTSCallUsage {
  /** Quién la sintetizó: 'elevenlabs', 'gemini', 'system'. */
  provider: string;
  /** El modelo de voz, si el proveedor tiene varios. */
  model?: string;
  /** Caracteres (puntos de código Unicode) del texto que se mandó a sintetizar. */
  characters: number;
  /** Duración del audio en segundos, si el módulo la conoce. */
  seconds?: number;
}
