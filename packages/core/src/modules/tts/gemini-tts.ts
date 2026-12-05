/**
 * GeminiTTS — cliente del API de Interactions de Gemini (ADR 0034 §1, parte b-1).
 *
 * Implementa `ITTSModule`. Hace `POST {base_url}/interactions` y extrae el
 * primer contenido `audio` de `steps[].content[]`, tal como lo devuelve la API
 * real (forma capturada con una llamada real el 2026-11-13). Valida el audio
 * con `parseWav` y devuelve siempre `audio/wav` con su duración en ms.
 *
 * Parte b-2: tiempo máximo de la petición, guardas de clave, voz y texto, y
 * aviso de privacidad. Parte c: contador mensual de segundos sintetizados, vía
 * un `TtsUsageSink` inyectado (la persistencia vive en el `core-host`; aquí no
 * hay `node:fs`) y aviso al cruzar `monthly_warn_seconds`. Parte §2: si la
 * emoción de la petición tiene `tts_style` en el personaje, el texto lleva
 * `annotations: [{ type: 'speech_metadata', style }]`; sin estilo, la clave no
 * se envía. Un fallo de configuración no detiene el arranque (el constructor
 * solo avisa); `synthesize` falla rápido. Los errores no reintentan nada (un
 * 429 debe saltar a la cadena de respaldo).
 *
 * Por contrato se instancia solo en el `core-host`: la clave vive en
 * `process.env.GEMINI_API_KEY` y no aparece en errores ni en logs.
 */

import { z } from 'zod';
import type { Logger } from '../../core/logger.js';
import type { ModuleDeps } from '../../core/module-loader.js';
import type { Character } from '../../character/schema.js';
import type { ITTSModule, TTSRequest, TTSResponse } from '../../interfaces/ITTSModule.js';
import type { Emotion } from '../../types/emotions.js';
import { countCodePoints } from './count-code-points.js';
import { parseWav } from './wav.js';

export const GeminiTTSConfigSchema = z.object({
  /** Identificador de la voz diseñada (`voice_…`). */
  voice_id: z.string().default(''),
  /** Modelo de síntesis. */
  model_id: z.string().min(1).default('gemini-3.8-flash-tts'),
  /** URL base del API. Existe solo para inyectar un servidor falso en tests. */
  base_url: z
    .string()
    .url()
    .refine(isPlainHttpUrl, 'debe ser http(s) sin credenciales ni query')
    .default('https://generativelanguage.googleapis.com/v1beta'),
  /** Tiempo máximo de la petición HTTP, en ms. */
  timeout_ms: z.number().int().positive().default(30_000),
  /** Segundos sintetizados al mes a partir de los cuales se avisa en el log (defecto: 100 min). */
  monthly_warn_seconds: z.number().int().positive().default(6000),
});

export type GeminiTTSConfig = z.infer<typeof GeminiTTSConfigSchema>;

export class GeminiTTSError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'GeminiTTSError';
    this.status = status;
  }
}

/**
 * Destino del contador mensual de segundos sintetizados. Lo implementa el
 * `core-host` (persistencia en disco); `core` solo conoce esta interfaz.
 * `record` devuelve el total del mes tras sumar y no debe lanzar (si lanza,
 * GeminiTTS lo captura y avisa una sola vez).
 */
export interface TtsUsageSink {
  record(seconds: number): number;
}

export interface GeminiTTSOptions {
  /** Override de la clave. Por defecto `process.env.GEMINI_API_KEY`. */
  apiKey?: string;
  /** Contador mensual de segundos. Sin él no se cuenta nada. */
  usage?: TtsUsageSink;
  /** Bloque `emotions:` del personaje, del que se lee `tts_style` por turno. */
  emotions?: Character['emotions'];
}

const ERROR_BODY_MAX = 200;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** http(s) sin usuario, contraseña ni query: así la URL nunca porta secretos. */
function isPlainHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      u.username === '' &&
      u.password === '' &&
      u.search === ''
    );
  } catch {
    return false;
  }
}

/** Sustituye cada aparición de los secretos (en crudo y escapados como JSON). */
function redact(input: string, secrets: string[]): string {
  let out = input;
  for (const secret of secrets) {
    if (secret === '') continue;
    const escaped = JSON.stringify(secret).slice(1, -1);
    for (const variant of new Set([secret, escaped])) {
      out = out.split(variant).join('[redactado]');
    }
  }
  return out;
}

/** Forma mínima de la respuesta: solo lo que se lee. */
interface InteractionResponse {
  steps?: { content?: { type?: string; data?: string }[] }[];
}

export class GeminiTTS implements ITTSModule {
  readonly id: string;
  private readonly config: GeminiTTSConfig;
  private readonly logger: Logger;
  private readonly apiKey: string | undefined;
  private readonly usage: TtsUsageSink | undefined;
  private readonly emotions: Character['emotions'] | undefined;
  private usageFailureWarned = false;

  constructor(rawConfig: unknown, deps: ModuleDeps, options: GeminiTTSOptions = {}) {
    const parsed = GeminiTTSConfigSchema.safeParse(rawConfig);
    if (!parsed.success) {
      throw new GeminiTTSError(
        `GeminiTTS: config inválida — ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      );
    }
    this.config = parsed.data;
    this.logger = deps.logger.child({ module: 'GeminiTTS' });
    this.apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
    this.usage = options.usage;
    this.emotions = options.emotions;
    this.id = `tts:gemini:${this.config.voice_id || '<sin-voice-id>'}`;
    if (this.apiKey === undefined || this.apiKey === '') {
      this.logger.warn(
        'GEMINI_API_KEY no está definida. GeminiTTS no podrá sintetizar hasta configurarla.',
      );
    } else {
      this.logger.info(
        'GeminiTTS: el texto hablado se envía a Google; con clave del nivel gratuito Google lo usa para mejorar sus productos.',
      );
    }
    if (this.config.voice_id.trim() === '') {
      this.logger.warn(
        'GeminiTTS: `voice_id` vacío en la config. Define el de la voz diseñada o sintetizar fallará.',
      );
    }
  }

  async synthesize(request: TTSRequest): Promise<TTSResponse> {
    if (this.apiKey === undefined || this.apiKey === '') {
      throw new GeminiTTSError('GeminiTTS: GEMINI_API_KEY no está definida.');
    }
    if (this.config.voice_id.trim() === '') {
      throw new GeminiTTSError('GeminiTTS: voice_id vacío. Configura el de la voz diseñada.');
    }
    if (request.text.trim().length === 0) {
      throw new GeminiTTSError('GeminiTTS: el texto a sintetizar está vacío.');
    }
    const url = `${this.config.base_url.replace(/\/$/, '')}/interactions`;
    const style = this.resolveStyle(request.emotion);
    const textItem =
      style === undefined
        ? { type: 'text', text: request.text }
        : {
            type: 'text',
            text: request.text,
            annotations: [{ type: 'speech_metadata', style }],
          };
    const body = {
      model: this.config.model_id,
      input: [{ type: 'user_input', content: [textItem] }],
      response_format: { type: 'audio' },
      generation_config: { speech_config: [{ voice: this.config.voice_id }] },
    };

    let response: HttpResult;
    try {
      response = await this.postWithTimeout(url, {
        method: 'POST',
        headers: { 'x-goog-api-key': this.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      const origin = new URL(url).origin;
      if (isAbortError(err)) {
        throw new GeminiTTSError(
          `GeminiTTS: tiempo agotado (${String(this.config.timeout_ms)} ms) esperando a ${origin}`,
          undefined,
          err,
        );
      }
      throw new GeminiTTSError(`GeminiTTS: fallo de red al llamar a ${origin}`, undefined, err);
    }

    if (!response.ok) {
      const rawDetail = response.text;
      // Se redacta antes de recortar para no dejar un trozo de la clave en el borde.
      const detail = redact(rawDetail, [this.apiKey, request.text]).slice(0, ERROR_BODY_MAX);
      if (response.status === 401) {
        throw new GeminiTTSError('GeminiTTS: 401 — GEMINI_API_KEY rechazada.', 401);
      }
      if (response.status === 429) {
        throw new GeminiTTSError(
          `GeminiTTS: 429 — cuota agotada o límite de peticiones. Detalles: ${detail}`,
          429,
        );
      }
      throw new GeminiTTSError(`GeminiTTS: ${response.status} — ${detail}`, response.status);
    }

    let json: InteractionResponse;
    try {
      json = JSON.parse(response.text) as InteractionResponse;
    } catch (err) {
      throw new GeminiTTSError('GeminiTTS: la respuesta no es JSON', response.status, err);
    }
    const base64 = extractAudioBase64(json);
    if (base64 === undefined) {
      throw new GeminiTTSError('GeminiTTS: la respuesta no trae audio', response.status);
    }
    if (!BASE64_RE.test(base64)) {
      throw new GeminiTTSError('GeminiTTS: el audio no es base64 válido', response.status);
    }
    const audio = Buffer.from(base64, 'base64');
    let info: ReturnType<typeof parseWav>;
    try {
      info = parseWav(audio);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'motivo desconocido';
      throw new GeminiTTSError(
        `GeminiTTS: el audio no es un WAV válido — ${reason}`,
        undefined,
        err,
      );
    }
    const seconds = info.durationMs / 1000;
    this.recordUsage(seconds);
    return {
      audio,
      mimeType: 'audio/wav',
      duration: info.durationMs,
      usage: {
        provider: 'gemini',
        model: body.model,
        characters: countCodePoints(textItem.text),
        seconds,
      },
    };
  }

  /**
   * Estilo de la emoción según el personaje. A diferencia de `resolveStability`
   * de ElevenLabs no hay valor por defecto: sin estilo no se envía nada.
   */
  private resolveStyle(emotion: Emotion | undefined): string | undefined {
    if (emotion === undefined) return undefined;
    return this.emotions?.[emotion]?.tts_style;
  }

  /**
   * Suma los segundos al contador mensual. Nunca propaga: un contador roto no
   * debe mudar a Shiro. Avisa al cruzar el umbral y, una sola vez, si el sink falla.
   */
  private recordUsage(seconds: number): void {
    if (this.usage === undefined) return;
    try {
      const total = this.usage.record(seconds);
      const threshold = this.config.monthly_warn_seconds;
      if (total >= threshold && total - seconds < threshold) {
        this.logger.warn(
          `GeminiTTS: se cruzó el umbral mensual de ${String(threshold)} s sintetizados (van ${String(Math.round(total))} s este mes). Revisa el uso en Google.`,
        );
      }
    } catch {
      if (!this.usageFailureWarned) {
        this.usageFailureWarned = true;
        this.logger.warn(
          'GeminiTTS: el contador de segundos falló; se sigue sintetizando sin contar.',
        );
      }
    }
  }

  /**
   * POST con tiempo máximo que cubre también la lectura del cuerpo: el
   * temporizador sigue vivo hasta tener el texto completo.
   */
  private async postWithTimeout(url: string, init: RequestInit): Promise<HttpResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, this.config.timeout_ms);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      let text: string;
      try {
        text = await response.text();
      } catch (err) {
        // Un cuerpo ilegible en un error HTTP no oculta el código; en un 200 sí es fallo.
        if (response.ok || controller.signal.aborted) throw err;
        text = '<sin cuerpo>';
      }
      return { ok: response.ok, status: response.status, text };
    } finally {
      clearTimeout(timeout);
    }
  }
}

/** Resultado de la petición con el cuerpo ya leído. */
interface HttpResult {
  ok: boolean;
  status: number;
  text: string;
}

/** AbortError venga de un DOMException, de un polyfill o de un fetch inyectado. */
function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError'
  );
}

/** Primer contenido `audio` con `data` dentro de `steps[].content[]`. */
function extractAudioBase64(json: InteractionResponse): string | undefined {
  for (const step of json.steps ?? []) {
    for (const item of step.content ?? []) {
      if (item.type === 'audio' && typeof item.data === 'string' && item.data !== '') {
        return item.data;
      }
    }
  }
  return undefined;
}
