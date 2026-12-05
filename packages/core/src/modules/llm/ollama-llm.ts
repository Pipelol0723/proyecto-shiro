/**
 * OllamaLLM — cliente del servidor Ollama local (`localhost:11434` por
 * defecto). Implementa `ILLMModule` con respuestas en una sola pasada.
 *
 * Decisiones clave (ADR 0014 ya las recoge en parte; el resto las
 * documentamos aquí porque son específicas de Ollama):
 *
 * 1. **Structured outputs con JSON schema** — Ollama 0.5+ permite pasar
 *    un schema al campo `format` que el modelo está obligado a
 *    satisfacer. Pedimos `{ text: string, emotion: <enum> }` para que
 *    el avatar y el TTS reciban siempre una emoción reconocida.
 *    Con `allowSilent` se ofrece además `silent`.
 *
 * 2. **Fallback `neutral`** — si por la razón que sea el modelo emite
 *    JSON malformado, una emoción desconocida, o el endpoint devuelve
 *    algo raro, devolvemos `emotion: 'neutral'` y dejamos pasar el
 *    texto crudo. Mejor degradar que romper el turno.
 *
 * 3. **Sin `generateStream` (todavía)** — el streaming nativo de Ollama
 *    emite chunks de la JSON serializada, lo que no es útil hasta que
 *    TTS exista y necesitemos chunks de texto. Cuando llegue ese hito,
 *    o (a) extraemos solo la porción `text` con un parser incremental,
 *    o (b) hacemos una segunda llamada sin formato JSON para streaming
 *    + una de clasificación. Decisión deferida.
 *
 * Browser-safe: usa `fetch` global. No importa nada de Node.
 */

import { z } from 'zod';
import type { ILLMModule, LLMRequest, LLMResponse } from '../../interfaces/ILLMModule.js';
import type { Logger } from '../../core/logger.js';
import type { ModuleDeps } from '../../core/module-loader.js';
import { EMOTIONS, isEmotion } from '../../types/emotions.js';
import {
  DEFAULT_OLLAMA_KEEP_ALIVE,
  DEFAULT_OLLAMA_NUM_CTX,
  OllamaKeepAliveSchema,
  OllamaNumGpuSchema,
  misnamedOllamaOption,
  salvageTruncatedText,
} from './ollama-options.js';
import { reportUsage } from './report-usage.js';

// ─── Schema de config ─────────────────────────────────────────────────

export const OllamaLLMConfigSchema = z.object({
  /** Nombre del modelo en Ollama (e.g. `qwen2.5:3b`, `qwen2.5:14b`). */
  model: z.string().min(1, 'OllamaLLM: `model` es obligatorio'),
  /** URL base del servidor Ollama. Default `http://localhost:11434`. */
  host: z.string().url().default('http://localhost:11434'),
  /** Temperatura de muestreo. 0.0 = determinista, 2.0 = muy creativo. */
  temperature: z.number().min(0).max(2).default(0.7),
  /** Timeout de la request en ms. Default 60s (modelos chicos responden <10s). */
  timeoutMs: z.number().int().positive().default(60_000),
  /**
   * Cuánto espera `warmUp` a que Ollama cargue el modelo, en ms. Mucho más
   * que un turno: en un equipo justo de memoria, cargar tarda minutos. No
   * puede pasar de 5 minutos: es lo que espera `fetch` a que llegue una
   * respuesta, y Ollama no contesta hasta que acaba de cargar.
   */
  warmUpTimeoutMs: z.number().int().positive().max(300_000).default(300_000),
  /**
   * Cuánto mantiene Ollama el modelo cargado tras la llamada: una duración
   * (`30m`, `1h`) o un número de segundos (`-1`: no descargarlo nunca).
   */
  keepAlive: OllamaKeepAliveSchema.default(DEFAULT_OLLAMA_KEEP_ALIVE),
  /**
   * Ventana de contexto en tokens. Tiene que ser la misma que la del
   * clasificador (`router.config.num_ctx`) si comparten modelo: con otra,
   * Ollama recarga el modelo en cada cambio.
   */
  numCtx: z.number().int().positive().default(DEFAULT_OLLAMA_NUM_CTX),
  /**
   * Tope de tokens de la respuesta. Acota una respuesta que se alarga sin
   * fin. Si se alcanza, se entrega el texto que llegó (ver `generate`).
   */
  numPredict: z.number().int().positive().default(1024),
  /** Capas del modelo en la GPU. Si se omite, Ollama decide. */
  numGpu: OllamaNumGpuSchema.optional(),
  /**
   * Deja que el modelo razone antes de contestar. Apagado: un modelo que
   * razona lo hace por defecto si no se le dice nada, y en un turno de
   * conversación la espera pasa de unos 3 s a más de 20 (medido con
   * `gemma4:e4b-it-qat`). A uno que no razona, `false` no le cambia nada;
   * `true` le hace devolver un error.
   */
  think: z.boolean().default(false),
});

export type OllamaLLMConfig = z.infer<typeof OllamaLLMConfigSchema>;

// ─── Errores ──────────────────────────────────────────────────────────

export class OllamaLLMError extends Error {
  /** Status HTTP cuando Ollama respondió con un error (404: falta el modelo). */
  readonly status?: number;

  constructor(message: string, cause?: unknown, status?: number) {
    // El segundo argumento del constructor de `Error` acepta `{ cause }`
    // desde ES2022 — eso pone la causa en `this.cause` sin necesidad
    // de declararlo como parámetro de clase.
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'OllamaLLMError';
    if (status !== undefined) this.status = status;
  }
}

// ─── Schema de la respuesta del modelo (lo que el LLM emite) ──────────

const OllamaChatResponseSchema = z.object({
  message: z.object({
    role: z.string(),
    content: z.string(),
  }),
  done: z.boolean(),
  /** `length` cuando la respuesta se cortó al llegar a `num_predict`. */
  done_reason: z.string().optional(),
  eval_count: z.number().optional(),
  prompt_eval_count: z.number().optional(),
});

const OllamaUsageSchema = z.object({
  prompt_eval_count: OllamaChatResponseSchema.shape.prompt_eval_count.catch(undefined),
  eval_count: OllamaChatResponseSchema.shape.eval_count.catch(undefined),
});

/** Schema que le pasamos a Ollama para forzar el formato de salida. */
function buildOutputSchema(allowSilent: boolean): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      text: { type: 'string' },
      emotion: { type: 'string', enum: [...EMOTIONS] },
      ...(allowSilent ? { silent: { type: 'boolean' } } : {}),
    },
    required: ['text', 'emotion'],
    additionalProperties: false,
  };
}

// ─── Implementación ───────────────────────────────────────────────────

export class OllamaLLM implements ILLMModule {
  readonly id: string;
  private readonly config: OllamaLLMConfig;
  private readonly logger: Logger;
  /** La carga en curso, si hay una: dos `warmUp` a la vez comparten petición. */
  private warming: Promise<void> | undefined;

  constructor(rawConfig: unknown, deps: ModuleDeps) {
    const misnamed = misnamedOllamaOption(rawConfig, 'camel');
    if (misnamed !== null) {
      throw new OllamaLLMError(`OllamaLLM: config inválida — ${misnamed}`);
    }
    const result = OllamaLLMConfigSchema.safeParse(rawConfig);
    if (!result.success) {
      throw new OllamaLLMError(
        `OllamaLLM: config inválida — ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
    }
    this.config = result.data;
    this.logger = deps.logger.child({ module: 'OllamaLLM' });
    this.id = `llm:ollama:${this.config.model}`;
  }

  async generate(request: LLMRequest): Promise<LLMResponse> {
    const allowSilent = request.allowSilent === true;
    const messages: { role: string; content: string }[] = [];
    if (request.systemPrompt !== undefined && request.systemPrompt.length > 0) {
      messages.push({ role: 'system', content: request.systemPrompt });
    }
    if (request.context !== undefined && request.context.length > 0) {
      // Inyectamos el contexto adicional como mensaje system también — el
      // LLM lo tratará como instrucción, no como un turno de usuario.
      messages.push({ role: 'system', content: request.context });
    }
    messages.push({ role: 'user', content: request.text });

    const body = {
      model: this.config.model,
      messages,
      stream: false,
      think: this.config.think,
      format: buildOutputSchema(allowSilent),
      keep_alive: this.config.keepAlive,
      options: {
        temperature: this.config.temperature,
        num_ctx: this.config.numCtx,
        num_predict: this.config.numPredict,
        num_gpu: this.config.numGpu,
      },
    };

    const url = `${this.config.host}/api/chat`;
    const cancel = request.signal;
    if (cancel?.aborted === true) {
      throw new OllamaLLMError(`OllamaLLM: llamada a ${url} cancelada antes de empezar`);
    }
    const controller = new AbortController();
    // El segundo corte puede llegar antes de que fetch o el cuerpo rechacen.
    const cut: { by?: 'timeout' | 'caller' } = {};
    const timeout = setTimeout(() => {
      cut.by ??= 'timeout';
      controller.abort();
    }, this.config.timeoutMs);
    const onCancel = (): void => {
      cut.by ??= 'caller';
      controller.abort();
    };
    cancel?.addEventListener('abort', onCancel, { once: true });

    let raw: unknown;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch((err: unknown) => {
          if (cut.by !== undefined) throw err;
          return '<sin cuerpo>';
        });
        throw new OllamaLLMError(
          `OllamaLLM: ${response.status} ${response.statusText} — ${text}`,
          undefined,
          response.status,
        );
      }

      try {
        raw = await response.json();
      } catch (err) {
        if (cut.by !== undefined) throw err;
        throw new OllamaLLMError('OllamaLLM: respuesta no es JSON', err);
      }
    } catch (err) {
      if (cut.by !== undefined) {
        // Cortarla cancela la carga del modelo en Ollama. Se vuelve a pedir,
        // ya sin prisa, para que el siguiente turno lo encuentre listo.
        void this.warmUp();
        if (cut.by === 'caller') {
          // Sin `cause`: el error del corte se leería como un tiempo agotado.
          throw new OllamaLLMError(`OllamaLLM: llamada a ${url} cancelada`);
        }
        throw new OllamaLLMError(
          `OllamaLLM: sin respuesta de ${url} en ${String(this.config.timeoutMs)} ms (puede estar cargando el modelo)`,
          err,
        );
      }
      if (err instanceof OllamaLLMError) throw err;
      throw new OllamaLLMError(`OllamaLLM: fallo al llamar a ${url}`, err);
    } finally {
      clearTimeout(timeout);
      cancel?.removeEventListener('abort', onCancel);
    }

    if (request.onUsage !== undefined) {
      // Los recuentos se pueden aprovechar aunque el mensaje no sea válido.
      const usage = OllamaUsageSchema.safeParse(raw);
      if (usage.success) {
        const { prompt_eval_count, eval_count } = usage.data;
        if (prompt_eval_count !== undefined || eval_count !== undefined) {
          reportUsage(
            request.onUsage,
            {
              provider: 'ollama',
              model: body.model,
              inputTokens: prompt_eval_count ?? 0,
              outputTokens: eval_count ?? 0,
            },
            this.logger,
          );
        }
      }
    }

    const parsed = OllamaChatResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new OllamaLLMError(
        `OllamaLLM: respuesta no tiene el shape esperado — ${parsed.error.message}`,
      );
    }

    this.warnIfContextIsTight(parsed.data.prompt_eval_count);

    const content = parsed.data.message.content;
    const output =
      parsed.data.done_reason === 'length'
        ? this.parseTruncated(content)
        : this.parseContent(content, allowSilent);

    return {
      ...output,
      tokensUsed: parsed.data.eval_count,
    };
  }

  /**
   * Pide a Ollama que cargue el modelo, sin generar nada, con el mismo
   * `keep_alive`, contexto y capas en GPU que un turno para evitar recargas.
   * Así el primer mensaje no paga la carga, que en un equipo justo de memoria
   * tarda más de lo que espera un turno.
   *
   * No lanza. Si ya hay una carga en curso, espera a esa.
   */
  warmUp(): Promise<void> {
    this.warming ??= this.loadModel().finally(() => {
      this.warming = undefined;
    });
    return this.warming;
  }

  private async loadModel(): Promise<void> {
    const { model } = this.config;
    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, this.config.warmUpTimeoutMs);
    try {
      // Un chat sin mensajes: Ollama carga el modelo y contesta al terminar.
      const response = await fetch(`${this.config.host}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [],
          stream: false,
          keep_alive: this.config.keepAlive,
          options: { num_ctx: this.config.numCtx, num_gpu: this.config.numGpu },
        }),
        signal: controller.signal,
      });
      await response.text().catch(() => '');
      if (response.ok) {
        this.logger.info(`modelo ${model} cargado en ${String(Date.now() - startedAt)} ms`);
      } else {
        this.logger.warn(
          `no se pudo cargar el modelo ${model}: Ollama contestó ${String(response.status)}`,
        );
      }
    } catch (err) {
      this.logger.warn(`no se pudo cargar el modelo ${model}`, { err });
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Si el prompt y el tope de la respuesta no caben juntos en el contexto,
   * Ollama recorta el prompt por su cuenta y sin avisar: Shiro pierde parte
   * de su personaje o de lo que recuerda. Aquí queda dicho.
   */
  private warnIfContextIsTight(promptTokens: number | undefined): void {
    if (promptTokens === undefined) return;
    const { numCtx, numPredict } = this.config;
    if (promptTokens + numPredict <= numCtx) return;
    this.logger.warn(
      `el prompt (${String(promptTokens)} tokens) y el tope de respuesta (${String(numPredict)}) no caben en num_ctx (${String(numCtx)}): Ollama puede estar recortando el contexto`,
    );
  }

  /**
   * La respuesta se cortó al llegar al tope de longitud (`num_predict`, o el
   * contexto lleno), así que el JSON suele venir a medias. Se entrega el
   * texto que llegó; sin esto, lo que se decía y se mostraba era el JSON
   * crudo. Si no llegó texto, el turno falla con su motivo.
   */
  private parseTruncated(content: string): LLMResponse {
    try {
      JSON.parse(content);
      // Se cortó justo al terminar: el JSON está entero.
      return this.parseContent(content);
    } catch {
      // Lo normal: JSON a medias.
    }
    const salvaged = salvageTruncatedText(content);
    if (salvaged === null) {
      throw new OllamaLLMError(
        `OllamaLLM: la respuesta llegó cortada por longitud (num_predict ${String(this.config.numPredict)}, num_ctx ${String(this.config.numCtx)}) antes de tener texto`,
      );
    }
    this.logger.warn(
      `respuesta cortada por longitud (num_predict ${String(this.config.numPredict)}, num_ctx ${String(this.config.numCtx)}): se entrega el texto que llegó`,
    );
    // La emoción, si llegó entera antes del corte.
    const emotionMatch = /"emotion"\s*:\s*"([a-z_]+)"/.exec(content);
    const emotion = isEmotion(emotionMatch?.[1]) ? emotionMatch[1] : 'neutral';
    // Los puntos suspensivos, solo si lo que se cortó fue el propio texto.
    const text = salvaged.complete ? salvaged.text : `${salvaged.text.trimEnd()}…`;
    return { text, emotion };
  }

  /**
   * Parsea el `message.content` (que el modelo emitió como JSON
   * estructurado). Si por algún motivo no parsea o trae una emoción
   * desconocida, degradamos: devolvemos el contenido crudo como `text`
   * y `emotion: 'neutral'`. Loguea el problema a `warn` para diagnóstico.
   */
  private parseContent(content: string, allowSilent = false): LLMResponse {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      this.logger.warn('content no parseó como JSON, degradando a neutral');
      return { text: content, emotion: 'neutral' };
    }
    if (typeof parsed !== 'object' || parsed === null) {
      this.logger.warn('content parseó pero no es objeto, degradando');
      return { text: content, emotion: 'neutral' };
    }
    const record = parsed as Record<string, unknown>;
    const text = typeof record.text === 'string' ? record.text : content;
    const emotion = isEmotion(record.emotion) ? record.emotion : 'neutral';
    if (!isEmotion(record.emotion)) {
      this.logger.warn(`emoción desconocida "${String(record.emotion)}", usando neutral`);
    }
    return { text, emotion, ...(allowSilent && record.silent === true ? { silent: true } : {}) };
  }
}
