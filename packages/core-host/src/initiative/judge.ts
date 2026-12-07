/**
 * El juicio barato antes de un turno propio (ADR 0036 §5 y §9): una pregunta
 * corta a un modelo sobre si merece la pena decir algo ahora. Es el segundo de
 * los tres pasos de un disparo espontáneo, entre las reglas y el turno.
 *
 * - Quién contesta lo elige `initiative.judge`: el modelo local, el de la nube
 *   o nadie (`none`: la respuesta es sí sin preguntar).
 * - Ante la duda, el fallo o la tardanza, la respuesta es no. `ask` no rechaza.
 * - No lleva el prompt del personaje ni la opción de callar: solo sí o no.
 * - Su gasto se anota a nombre de Shiro, también si la respuesta llega tarde.
 *
 * Quien llama decide qué disparos lo necesitan (`silence` en el bloque 1).
 * Con `local`, el modelo local debe estar en marcha: si no contesta, Shiro no
 * comenta el silencio y queda un aviso en el log.
 */

import type { ILLMModule, IMemoryModule, Logger, SpontaneousKind } from '@proyecto-shiro/core';
import { fetchContext, type MemoryReadsConfig } from '../pipeline/conversation-flow.js';
import { formatMoment } from '../pipeline/moment-context.js';
import type { TurnUsage, UsageMeter } from '../usage/usage-meter.js';
import { lastOwnComments, TRIGGER_REASONS } from './own-turn-context.js';

export const JUDGE_SYSTEM_PROMPT =
  'Decides si Shiro, una compañera de IA con voz, dice algo ahora por su cuenta: nadie le ha escrito. ' +
  'Mira el contexto: la hora, cuánto hace del último mensaje, de qué se hablaba y lo último que dijo por su cuenta. ' +
  'Contesta en "text" solo «sí» o «no». Ante la duda, «no».';
export const JUDGE_PROMPT = '¿Merece la pena que Shiro diga algo ahora por su cuenta?';

export interface Judge {
  /**
   * ¿Merece la pena decir algo ahora por este disparo? No rechaza nunca:
   * ante la duda, el fallo o la tardanza, la respuesta es no.
   */
  ask(kind: SpontaneousKind): Promise<boolean>;
  /** Corta la consulta que esté en marcha, si la hay. */
  dispose(): void;
}

export interface JudgeOptions {
  /** `initiative.judge`. Con `none` no se pregunta a nadie: la respuesta es sí. */
  mode: 'local' | 'cloud' | 'none';
  llmCloud: ILLMModule;
  llmLocal: ILLMModule;
  memory: IMemoryModule;
  memoryReads: MemoryReadsConfig;
  userId: string;
  /** Cuánto se espera la respuesta, en ms (`initiative.judge_timeout_seconds`). */
  timeoutMs: number;
  logger: Logger;
  usage?: UsageMeter;
  /** Para los tests. Sin ella, `() => new Date()`. */
  now?: () => Date;
}

export function isYes(text: string): boolean {
  return /^[\s\p{P}\p{S}]*s[ií](?!\p{L})/u.test(text.normalize().toLowerCase());
}

export function createJudge(options: JudgeOptions): Judge {
  const { mode, memory, memoryReads, userId, timeoutMs, now = () => new Date() } = options;
  const logger = options.logger.child({ module: 'Judge' });
  const llm = mode === 'local' ? options.llmLocal : options.llmCloud;
  let inFlight: AbortController | undefined;
  let disposed = false;

  return {
    async ask(kind) {
      const verdict = (yes: boolean, reason?: string): boolean => {
        logger.debug('veredicto del juicio previo', {
          kind,
          yes,
          ...(reason !== undefined ? { reason } : {}),
        });
        return yes;
      };
      if (disposed) return verdict(false, 'cerrado');
      if (mode === 'none') return verdict(true);
      if (inFlight !== undefined) return verdict(false, 'consulta anterior en marcha');

      const controller = new AbortController();
      inFlight = controller;
      const { signal } = controller;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let usage: TurnUsage | undefined;
      let stopWaiting = (): void => undefined;
      const stopped = new Promise<boolean>((resolve) => {
        stopWaiting = () => resolve(false);
      });
      signal.addEventListener('abort', stopWaiting, { once: true });

      const request = (async () => {
        try {
          const { memoryContext, lastOwnerMessageAt, recent } = await fetchContext(
            memory,
            undefined,
            userId,
            undefined,
            memoryReads,
            logger,
          );
          if (signal.aborted) return false;

          const moment = formatMoment({
            now: now(),
            ...(lastOwnerMessageAt !== undefined ? { lastOwnerMessageAt } : {}),
          });
          const lines = ['Juicio previo a un turno propio:', `- Motivo: ${TRIGGER_REASONS[kind]}.`];
          const comments = lastOwnComments(recent);
          if (comments.length > 0) {
            const quoted = comments.map((comment) => `«${comment}»`).join('; ');
            lines.push(`- Lo último que dijo por su cuenta: ${quoted}.`);
          }
          const context = [memoryContext, moment, lines.join('\n')].filter(Boolean).join('\n\n');
          usage = options.usage?.forTurn('shiro');
          const turnUsage = usage;

          // Como en hybrid-router.ts, agotar el plazo no aborta la petición:
          // Ollama cancelaría la carga del modelo. Se espera a que acabe antes de lanzar otra.
          timer = setTimeout(() => {
            logger.warn('el modelo no contestó al juicio previo a tiempo', { kind, timeoutMs });
            stopWaiting();
          }, timeoutMs);
          timer.unref();

          const response = await llm.generate({
            text: JUDGE_PROMPT,
            systemPrompt: JUDGE_SYSTEM_PROMPT,
            context,
            userId,
            signal,
            ...(turnUsage !== undefined ? { onUsage: (call) => turnUsage.onLLM(call) } : {}),
          });
          return isYes(response.text);
        } finally {
          inFlight = undefined;
        }
      })();

      const finish = async (): Promise<void> => {
        try {
          await usage?.finish();
        } catch (err) {
          logger.warn('no se pudo cerrar el gasto del juicio previo', { err, kind });
        }
      };
      // El gasto se cierra con la petición real, aunque el veredicto ya se haya dado.
      void request.then(
        () => finish(),
        () => finish(),
      );

      try {
        const yes = await Promise.race([request, stopped]);
        return verdict(!signal.aborted && yes);
      } catch (err) {
        if (!signal.aborted) logger.warn('falló el juicio previo al turno propio', { err, kind });
        return verdict(false);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stopWaiting);
      }
    },
    dispose() {
      disposed = true;
      inFlight?.abort();
    },
  };
}
