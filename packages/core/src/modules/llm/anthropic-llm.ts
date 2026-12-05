/**
 * AnthropicLLM — cliente de la API de Anthropic vía `@anthropic-ai/sdk`.
 *
 * Análogo a `OllamaLLM` pero contra `api.anthropic.com`. La diferencia
 * fundamental es que Anthropic no tiene `format: json` con schema; en
 * su lugar usamos **tool use forzado** (ADR 0014 lo recoge):
 *
 *   - Declaramos una "herramienta" `respond` cuyo `input_schema` es
 *     `{ text: string, emotion: <enum> }`. Con `allowSilent` se ofrece además `silent`.
 *   - `tool_choice: { type: 'tool', name: 'respond' }` obliga al modelo
 *     a llamar exactamente esa herramienta.
 *   - Extraemos el `tool_use` block del response y leemos su `input`.
 *
 * El resultado es equivalente al `format` de Ollama: el modelo emite
 * JSON garantizado. Si por algún motivo no llega un tool_use válido,
 * degradamos a `emotion: 'neutral'` con el texto crudo del mejor
 * bloque disponible.
 *
 * Lectura de la API key: `process.env.ANTHROPIC_API_KEY` al construir.
 * Si falta, el constructor **no lanza** — solo deja `apiKey: undefined`.
 * `generate()` lanza con mensaje claro la primera vez que se invoca.
 * Razón: bootstrap del server no debe romper si el dev solo usa Ollama.
 *
 * Browser-safe a nivel de tipos (no importa `node:*`), pero el cliente
 * **solo debe correr server-side** porque la key vive en `process.env`.
 * ADR 0012 lo enforza ubicando este módulo en el server.
 */

import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type {
  GenerateWithToolsOptions,
  ILLMModule,
  LLMRequest,
  LLMResponse,
} from '../../interfaces/ILLMModule.js';
import type { Logger } from '../../core/logger.js';
import type { ModuleDeps } from '../../core/module-loader.js';
import { type Emotion, EMOTIONS, isEmotion } from '../../types/emotions.js';
import type { TurnFailureReason } from '../../types/turn-failure.js';
import { reportUsage } from './report-usage.js';

// ─── Schema de config ─────────────────────────────────────────────────

export const AnthropicLLMConfigSchema = z.object({
  /**
   * Modelo a usar. Default `claude-sonnet-4-6`. Lista de modelos
   * disponibles: https://docs.claude.com/en/docs/about-claude/models
   */
  model: z.string().min(1).default('claude-sonnet-4-6'),
  /** Tokens máximos de la respuesta. Default 1024. */
  max_tokens: z.number().int().positive().default(1024),
  /** Temperatura. Anthropic usa 0-1 (no 0-2 como Ollama). */
  temperature: z.number().min(0).max(1).default(1.0),
  /**
   * Cota de vueltas LLM↔tools en el loop tool-use (ADR 0022 §5). Evita
   * que el modelo entre en bucle pidiendo tools. Default 5.
   */
  max_tool_rounds: z.number().int().positive().default(5),
  /**
   * Tope de cada llamada a la API, en ms, reintentos del SDK incluidos.
   * Default 2 minutos. Vale para una respuesta de `max_tokens`: una llamada
   * que pide más tokens (self-dev) tiene más tiempo, en proporción, y una que
   * pide menos tiene el mismo: el tope no baja del configurado. Sin él
   * mandaba el del SDK, que es de minutos por intento, y un turno colgado
   * para la cola de turnos (ADR 0036 §1).
   */
  timeout_ms: z.number().int().positive().default(120_000),
});

export type AnthropicLLMConfig = z.infer<typeof AnthropicLLMConfigSchema>;

// ─── Errores ──────────────────────────────────────────────────────────

export class AnthropicLLMError extends Error {
  /**
   * Motivo del fallo cuando el error del SDK no trae una pista que se pueda
   * leer desde fuera. Lo usa `classifyTurnFailure`.
   */
  readonly failureReason?: TurnFailureReason;

  constructor(message: string, cause?: unknown, failureReason?: TurnFailureReason) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'AnthropicLLMError';
    if (failureReason !== undefined) this.failureReason = failureReason;
  }
}

/**
 * Motivo de un error del SDK que no se deduce de su `status`:
 * - Un fallo de conexión o un tiempo límite no traen `status`, `cause` ni
 *   `code`, y el SDK no fija `name`.
 * - El saldo agotado llega como un 400 corriente; solo lo distingue el texto.
 * Lo demás (401, 404, 429, 5xx) lo clasifica `classifyTurnFailure` por el
 * `status` de la causa.
 */
function sdkFailureReason(err: unknown): TurnFailureReason | undefined {
  // El tiempo límite es una subclase del fallo de conexión: va antes.
  if (err instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (err instanceof Anthropic.APIConnectionError) return 'unavailable';
  if (err instanceof Anthropic.BadRequestError && /credit balance/i.test(err.message)) {
    return 'quota';
  }
  return undefined;
}

// ─── Opciones de DI ───────────────────────────────────────────────────

export interface AnthropicLLMOptions {
  /**
   * Cliente del SDK pre-construido. Útil para tests (mock) y para
   * casos donde el caller quiera reutilizar conexiones. Si se omite,
   * el constructor crea uno leyendo `ANTHROPIC_API_KEY` del entorno.
   */
  client?: Anthropic;
  /**
   * Override de la API key. Sobrescribe la del entorno. Útil cuando
   * el server obtiene la key por otro canal (vault, secret manager).
   */
  apiKey?: string;
}

// ─── Tool schema (input que el modelo debe satisfacer) ─────────────────

const TOOL_NAME = 'respond';

/** El mayor retraso que admite `setTimeout`: uno más largo se dispara al instante. */
const MAX_TIMER_MS = 2_147_483_647;

function buildResponseToolSchema(allowSilent: boolean): Anthropic.Tool.InputSchema {
  return {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'La respuesta verbal de Shiro al usuario.' },
      emotion: {
        type: 'string',
        enum: [...EMOTIONS],
        description: 'La emoción dominante de la respuesta — la usa el avatar y el TTS.',
      },
      ...(allowSilent
        ? {
            silent: {
              type: 'boolean',
              description:
                'Ponlo en true si decides no decir nada ahora. Entonces `text` no se usa.',
            },
          }
        : {}),
    },
    required: ['text', 'emotion'],
  };
}

/**
 * La tool `respond` — el "canal" del structured output `{text, emotion}`.
 * En `generate` es la única tool (forzada). En `generateWithTools` es la
 * tool TERMINAL del loop: el modelo la llama cuando ya tiene la respuesta
 * final, en vez de pedir otra herramienta.
 */
function respondTool(allowSilent = false): Anthropic.Tool {
  return {
    name: TOOL_NAME,
    description: 'Responde al usuario con un texto y la emoción dominante de la respuesta.',
    input_schema: buildResponseToolSchema(allowSilent),
  };
}

// ─── Implementación ───────────────────────────────────────────────────

export class AnthropicLLM implements ILLMModule {
  readonly id: string;
  private readonly config: AnthropicLLMConfig;
  private readonly logger: Logger;
  private readonly client: Anthropic | null;

  constructor(rawConfig: unknown, deps: ModuleDeps, options: AnthropicLLMOptions = {}) {
    const result = AnthropicLLMConfigSchema.safeParse(rawConfig);
    if (!result.success) {
      throw new AnthropicLLMError(
        `AnthropicLLM: config inválida — ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
    }
    this.config = result.data;
    this.logger = deps.logger.child({ module: 'AnthropicLLM' });
    this.id = `llm:anthropic:${this.config.model}`;

    if (options.client) {
      // DI: tests inyectan un mock del cliente del SDK.
      this.client = options.client;
    } else {
      const apiKey = options.apiKey ?? readApiKeyFromEnv();
      if (apiKey === undefined) {
        // Bootstrap no debe romper si el dev solo usa Ollama. Logueamos
        // la falta y dejamos el client como null — `generate` lanzará.
        this.logger.warn(
          'ANTHROPIC_API_KEY no está definida. AnthropicLLM no podrá generar hasta configurarla.',
        );
        this.client = null;
      } else {
        this.client = new Anthropic({ apiKey });
      }
    }
  }

  async generate(request: LLMRequest): Promise<LLMResponse> {
    if (this.client === null) {
      throw new AnthropicLLMError(
        'AnthropicLLM: ANTHROPIC_API_KEY no está configurada — no se puede invocar generate.',
        undefined,
        'missing-key',
      );
    }

    const system = this.buildSystem(request);
    const allowSilent = request.allowSilent === true;

    const client = this.client;
    const response = await this.callWithDeadline(
      this.config.max_tokens,
      'AnthropicLLM: fallo al llamar a la API',
      request.signal,
      request.onUsage,
      (signal) =>
        client.messages.create(
          {
            model: this.config.model,
            max_tokens: this.config.max_tokens,
            temperature: this.config.temperature,
            ...(system.length > 0 ? { system } : {}),
            messages: [{ role: 'user', content: request.text }],
            tools: [respondTool(allowSilent)],
            tool_choice: { type: 'tool', name: TOOL_NAME },
          },
          { signal },
        ),
    );

    return {
      ...this.extractToolUse(response, allowSilent),
      tokensUsed: response.usage.input_tokens + response.usage.output_tokens,
    };
  }

  /**
   * Hace una llamada a la API con su tope de tiempo. El tope es el de la
   * config para `max_tokens` y crece en proporción si la llamada pide más.
   *
   * Al cumplirse, la llamada se da por fallida en ese momento y además se
   * corta con la señal, que el SDK no reintenta. No se espera a que el SDK
   * la suelte: si estaba en la pausa entre dos reintentos, no mira la señal
   * hasta que la pausa acaba.
   *
   * `cancel` es la señal de quien pidió la respuesta (ADR 0036 §2): la corta
   * igual que el tope, sin esperar al SDK, y con ella ya disparada no se llama.
   */
  private async callWithDeadline(
    maxTokens: number,
    failureMessage: string,
    cancel: AbortSignal | undefined,
    onUsage: LLMRequest['onUsage'],
    call: (signal: AbortSignal) => Promise<Anthropic.Message>,
  ): Promise<Anthropic.Message> {
    if (cancel?.aborted === true) {
      throw new AnthropicLLMError(`${failureMessage}: llamada cancelada antes de empezar`);
    }
    const scale = Math.max(1, maxTokens / this.config.max_tokens);
    const deadlineMs = Math.min(Math.round(this.config.timeout_ms * scale), MAX_TIMER_MS);
    const controller = new AbortController();
    let reject: (err: AnthropicLLMError) => void = () => undefined;
    const stopped = new Promise<never>((_resolve, rejectStopped) => {
      reject = rejectStopped;
    });
    /** Da la llamada por fallida ya, y además la corta. */
    const stop = (why: string, failureReason?: TurnFailureReason): void => {
      reject(new AnthropicLLMError(`${failureMessage}: ${why}`, undefined, failureReason));
      controller.abort();
    };
    const timer = setTimeout(() => {
      stop(`sin respuesta en ${String(deadlineMs)} ms`, 'timeout');
    }, deadlineMs);
    const onCancel = (): void => {
      stop('llamada cancelada');
    };
    cancel?.addEventListener('abort', onCancel, { once: true });
    try {
      const request = call(controller.signal);
      // La llamada cortada acaba fallando por su cuenta, ya sin nadie esperándola.
      void request.catch(() => undefined);
      if (onUsage !== undefined) {
        // Se avisa en cuanto llega la respuesta, antes de devolverla; y si llega
        // después del corte, lo que consumió se avisa igual.
        void request.then(
          (response) => {
            this.reportMessageUsage(response, onUsage);
          },
          () => undefined,
        );
      }
      return await Promise.race([request, stopped]);
    } catch (err) {
      if (err instanceof AnthropicLLMError) throw err;
      throw new AnthropicLLMError(failureMessage, err, sdkFailureReason(err));
    } finally {
      clearTimeout(timer);
      cancel?.removeEventListener('abort', onCancel);
    }
  }

  private reportMessageUsage(response: Anthropic.Message, onUsage: LLMRequest['onUsage']): void {
    const { usage } = response;
    if (usage == null) return;
    reportUsage(
      onUsage,
      {
        provider: 'anthropic',
        model: response.model ?? this.config.model,
        inputTokens:
          usage.input_tokens +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0),
        outputTokens: usage.output_tokens,
      },
      this.logger,
    );
  }

  /**
   * Loop tool-use (ADR 0022 §5). Ofrece las `options.tools` + la tool
   * terminal `respond`, con `tool_choice: any` (el modelo SIEMPRE llama
   * una tool: o una real, o `respond`). Cada vuelta: si pide `respond` →
   * respuesta final; si pide una tool real → la ejecuta vía
   * `options.executeTool` (donde vive el gate de permisos) y mete el
   * `tool_result` en la conversación → siguiente vuelta. Cota `maxRounds`.
   */
  async generateWithTools(
    request: LLMRequest,
    options: GenerateWithToolsOptions,
  ): Promise<LLMResponse> {
    if (this.client === null) {
      throw new AnthropicLLMError(
        'AnthropicLLM: ANTHROPIC_API_KEY no está configurada — no se puede invocar generateWithTools.',
        undefined,
        'missing-key',
      );
    }
    const client = this.client;
    const system = this.buildSystem(request);
    const tools: Anthropic.Tool[] = [
      ...options.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
      })),
      respondTool(),
    ];
    const maxRounds = options.maxRounds ?? this.config.max_tool_rounds;
    const maxTokens = options.maxTokens ?? this.config.max_tokens;
    // Tras un corte no empieza otra herramienta ni otra vuelta (ADR 0036 §2).
    // Se mira también al volver de cada una: la última no deja otra ocasión.
    const throwIfCancelled = (): void => {
      if (request.signal?.aborted === true) {
        throw new AnthropicLLMError('AnthropicLLM: llamada cancelada (tool loop)');
      }
    };
    const messages: Anthropic.MessageParam[] = [{ role: 'user', content: request.text }];
    let totalTokens = 0;

    for (let round = 0; round < maxRounds; round++) {
      const response = await this.callWithDeadline(
        maxTokens,
        'AnthropicLLM: fallo al llamar a la API (tool loop)',
        request.signal,
        request.onUsage,
        (signal) =>
          client.messages.create(
            {
              model: this.config.model,
              max_tokens: maxTokens,
              temperature: this.config.temperature,
              ...(system.length > 0 ? { system } : {}),
              messages,
              tools,
              tool_choice: { type: 'any' },
            },
            { signal },
          ),
      );
      totalTokens += response.usage.input_tokens + response.usage.output_tokens;
      // Un tool_use grande (p.ej. `fs:write` de un archivo entero) truncado por
      // `max_tokens` llega con el JSON de args incompleto → la tool falla con
      // args inválidos. Avisamos claro en vez de dejarlo como un `ok:false` mudo.
      if (response.stop_reason === 'max_tokens') {
        this.logger.warn(
          `respuesta truncada por max_tokens (${String(maxTokens)}) — un tool_use grande puede quedar con args incompletos. Subí maxTokens.`,
        );
      }

      const toolUses = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      const respondBlock = toolUses.find((b) => b.name === TOOL_NAME);
      if (respondBlock) {
        const { text, emotion } = this.parseRespondInput(
          respondBlock.input as Record<string, unknown>,
        );
        return { text, emotion, tokensUsed: totalTokens };
      }
      if (toolUses.length === 0) {
        // Sin tool_use (raro con tool_choice:any). Degradamos a texto.
        const textBlock = response.content.find((b): b is Anthropic.TextBlock => b.type === 'text');
        return { text: textBlock?.text ?? '', emotion: 'neutral', tokensUsed: totalTokens };
      }

      // Ejecuta cada tool real y prepara los tool_result para la próxima vuelta.
      messages.push({ role: 'assistant', content: response.content });
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const use of toolUses) {
        throwIfCancelled();
        const result = await options.executeTool(use.name, use.input);
        throwIfCancelled();
        toolResults.push({
          type: 'tool_result',
          tool_use_id: use.id,
          content: result.output,
          is_error: !result.ok,
        });
      }
      messages.push({ role: 'user', content: toolResults });
    }

    this.logger.warn(`tool loop superó ${String(maxRounds)} vueltas sin respuesta final`);
    return {
      text: '(no pude completar la tarea con las herramientas disponibles)',
      emotion: 'neutral',
      tokensUsed: totalTokens,
    };
  }

  /**
   * Construye el `system` de Anthropic: systemPrompt del personaje +
   * contexto de memoria del turno, separados.
   */
  private buildSystem(request: LLMRequest): string {
    const parts: string[] = [];
    if (request.systemPrompt !== undefined && request.systemPrompt.length > 0) {
      parts.push(request.systemPrompt);
    }
    if (request.context !== undefined && request.context.length > 0) {
      parts.push(`Contexto adicional:\n${request.context}`);
    }
    return parts.join('\n\n');
  }

  /** Lee la respuesta estructurada del `input` de la tool `respond`. */
  private parseRespondInput(input: Record<string, unknown>, allowSilent = false): LLMResponse {
    const text = typeof input.text === 'string' ? input.text : '';
    const emotion: Emotion = isEmotion(input.emotion) ? input.emotion : 'neutral';
    if (!isEmotion(input.emotion)) {
      this.logger.warn(`emoción desconocida "${String(input.emotion)}", usando neutral`);
    }
    return { text, emotion, ...(allowSilent && input.silent === true ? { silent: true } : {}) };
  }

  /**
   * Busca el bloque `tool_use` `respond` y extrae la respuesta estructurada.
   * Si no hay tool_use válido, degrada al primer
   * bloque de texto disponible con emoción `'neutral'`.
   */
  private extractToolUse(response: Anthropic.Message, allowSilent: boolean): LLMResponse {
    const toolBlock = response.content.find(
      (block): block is Anthropic.ToolUseBlock => block.type === 'tool_use',
    );
    if (
      toolBlock?.name === TOOL_NAME &&
      typeof toolBlock.input === 'object' &&
      toolBlock.input !== null
    ) {
      return this.parseRespondInput(toolBlock.input as Record<string, unknown>, allowSilent);
    }
    const textBlock = response.content.find(
      (block): block is Anthropic.TextBlock => block.type === 'text',
    );
    this.logger.warn('respuesta sin tool_use válido, degradando a texto crudo + neutral');
    return { text: textBlock?.text ?? '', emotion: 'neutral' };
  }
}

/**
 * Lee `ANTHROPIC_API_KEY` del entorno si Node está disponible. En
 * browser (testing con jsdom, por ejemplo) devuelve `undefined`.
 *
 * Un string vacío también se trata como "ausente" — el SDK fallaría
 * con apiKey="", mejor degradar al mismo camino que cuando falta.
 */
function readApiKeyFromEnv(): string | undefined {
  if (typeof process === 'undefined') return undefined;
  const raw = process.env.ANTHROPIC_API_KEY;
  if (raw === undefined || raw.length === 0) return undefined;
  return raw;
}
