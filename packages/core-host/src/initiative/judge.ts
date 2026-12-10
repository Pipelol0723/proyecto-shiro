/**
 * El juicio barato antes de un turno propio (ADR 0036 §5 y §9): una pregunta
 * corta a un modelo sobre si merece la pena decir algo ahora. Es el segundo de
 * los tres pasos de un disparo espontáneo, entre las reglas y el turno.
 *
 * - Quién contesta lo elige `initiative.judge`: el modelo local, el de la nube
 *   o nadie (`none`: la respuesta es sí sin preguntar).
 * - El veredicto distingue un «no» de una consulta no disponible. `ask` solo acepta un «sí».
 * - No lleva el prompt del personaje ni la opción de callar: solo sí o no.
 * - Su gasto se anota a nombre de Shiro, también si la respuesta llega tarde.
 *
 * Quien llama decide qué motivos lo necesitan (el silencio, los apuntes y
 * opinar, que lleva su propia pregunta).
 * Con `local`, el modelo local debe estar en marcha: si no contesta, Shiro no
 * comenta el silencio y queda un aviso en el log.
 */

import { localDay, type ILLMModule, type Logger } from '@proyecto-shiro/core';
import type { TurnMemory } from '../memory/memory-views.js';
import { formatNoteLine } from '../notes/turn-notes.js';
import { fetchContext, type MemoryReadsConfig } from '../pipeline/conversation-flow.js';
import { formatMoment } from '../pipeline/moment-context.js';
import type { TurnUsage, UsageMeter } from '../usage/usage-meter.js';
import {
  lastOwnComments,
  motiveKind,
  motiveOccasion,
  TRIGGER_REASONS,
  type Motive,
} from './own-turn-context.js';

export const JUDGE_SYSTEM_PROMPT =
  'Decides si Shiro, una compañera de IA con voz, dice algo ahora por su cuenta: nadie le ha escrito. ' +
  'Mira el contexto: la hora, cuánto hace del último mensaje, de qué se hablaba y lo último que dijo por su cuenta. ' +
  'Contesta en "text" solo «sí» o «no». Ante la duda, «no».';
export const JUDGE_PROMPT = '¿Merece la pena que Shiro diga algo ahora por su cuenta?';

export const JUDGE_NOTE_SYSTEM_PROMPT =
  'Decides si Shiro, una compañera de IA con voz, saca ahora por su cuenta un apunte que tenía sobre algo pendiente con el usuario: nadie le ha escrito. ' +
  'Mira el contexto: la hora, cuánto hace del último mensaje, de qué se hablaba, el apunte y lo último que dijo por su cuenta. ' +
  'Di que no si ya se habló de ello, si ya está resuelto o si no es buen momento. ' +
  'Contesta en "text" solo «sí» o «no». Ante la duda, «no».';
export const JUDGE_NOTE_PROMPT =
  '¿Sigue viniendo a cuento que Shiro saque ahora ese apunte por su cuenta?';

export const JUDGE_OPINION_SYSTEM_PROMPT =
  'Decides si Shiro, una compañera de IA con voz, da ahora por su cuenta su opinión sobre lo último que habló con el usuario: nadie le ha escrito y la conversación se paró hace unos minutos. ' +
  'Mira el contexto: de qué se hablaba, cómo quedó y lo último que dijo por su cuenta. ' +
  'Di que sí solo si queda algo que Shiro pueda opinar, discutir o proponer y que todavía no se dijo. ' +
  'Di que no si la conversación quedó cerrada, si fue un trámite o si Shiro ya dio su opinión. ' +
  'Contesta en "text" solo «sí» o «no». Ante la duda, «no».';
export const JUDGE_OPINION_PROMPT =
  '¿Tiene Shiro algo propio que opinar o proponer sobre lo último que se habló?';

/** La pregunta de cada motivo: la del apunte, la de opinar o la de siempre. */
function judgePrompts(motive: Motive): { text: string; systemPrompt: string } {
  if (typeof motive !== 'string') {
    return { text: JUDGE_NOTE_PROMPT, systemPrompt: JUDGE_NOTE_SYSTEM_PROMPT };
  }
  if (motive === 'opinion') {
    return { text: JUDGE_OPINION_PROMPT, systemPrompt: JUDGE_OPINION_SYSTEM_PROMPT };
  }
  return { text: JUDGE_PROMPT, systemPrompt: JUDGE_SYSTEM_PROMPT };
}

/** `unavailable`: no se pudo preguntar o no llegó respuesta. */
export type JudgeVerdict = 'yes' | 'no' | 'unavailable';

export interface Judge {
  /** El veredicto sobre ese motivo. No rechaza nunca. */
  verdict(motive: Motive): Promise<JudgeVerdict>;
  /** ¿Merece la pena? Solo si el veredicto es `yes`. */
  ask(motive: Motive): Promise<boolean>;
  /** Corta la consulta que esté en marcha, si la hay. */
  dispose(): void;
}

export interface JudgeOptions {
  /** `initiative.judge`. Con `none` no se pregunta a nadie: la respuesta es sí. */
  mode: 'local' | 'cloud' | 'none';
  llmCloud: ILLMModule;
  llmLocal: ILLMModule;
  memory: TurnMemory;
  memoryReads: MemoryReadsConfig;
  userId: string;
  /** Cuánto se espera la respuesta, en ms (`initiative.judge_timeout_seconds`). */
  timeoutMs: number;
  logger: Logger;
  usage?: UsageMeter;
  /**
   * Lo que los sentidos saben ahora, para los datos del momento (ADR 0038
   * §5). Sin ella, nada. No lanza: de los fallos se ocupa quien la crea.
   */
  senseLines?: () => readonly string[];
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

  async function verdict(motive: Motive): Promise<JudgeVerdict> {
    const kind = motiveKind(motive);
    const note = typeof motive === 'string' ? undefined : motive.note;
    const report = (result: JudgeVerdict, reason?: string): JudgeVerdict => {
      logger.debug('veredicto del juicio previo', {
        kind,
        yes: result === 'yes',
        ...(reason !== undefined ? { reason } : {}),
      });
      return result;
    };
    if (disposed) return report('unavailable', 'cerrado');
    if (mode === 'none') return report('yes');
    if (inFlight !== undefined) return report('unavailable', 'consulta anterior en marcha');

    const controller = new AbortController();
    inFlight = controller;
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let usage: TurnUsage | undefined;
    let stopWaiting = (): void => undefined;
    const stopped = new Promise<JudgeVerdict>((resolve) => {
      stopWaiting = () => resolve('unavailable');
    });
    signal.addEventListener('abort', stopWaiting, { once: true });

    const request = (async (): Promise<JudgeVerdict> => {
      try {
        const { memoryContext, lastOwnerMessageAt, recent } = await fetchContext(
          memory,
          undefined,
          userId,
          undefined,
          memoryReads,
          logger,
        );
        if (signal.aborted) return 'unavailable';

        const currentTime = now();
        const moment = formatMoment({
          now: currentTime,
          ...(lastOwnerMessageAt !== undefined ? { lastOwnerMessageAt } : {}),
          senses: options.senseLines?.() ?? [],
        });
        const lines = [
          'Juicio previo a un turno propio:',
          `- Motivo: ${TRIGGER_REASONS[motiveOccasion(motive)]}.`,
        ];
        if (note !== undefined) {
          lines.push(
            `- Apunte que Shiro quiere sacar ahora: ${formatNoteLine(note, localDay(currentTime))}`,
          );
        }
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
          ...judgePrompts(motive),
          context,
          userId,
          signal,
          ...(turnUsage !== undefined ? { onUsage: (call) => turnUsage.onLLM(call) } : {}),
        });
        return isYes(response.text) ? 'yes' : 'no';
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
      const result = await Promise.race([request, stopped]);
      return report(signal.aborted ? 'unavailable' : result);
    } catch (err) {
      if (!signal.aborted) logger.warn('falló el juicio previo al turno propio', { err, kind });
      return report('unavailable');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stopWaiting);
    }
  }

  return {
    verdict,
    async ask(motive) {
      return (await verdict(motive)) === 'yes';
    },
    dispose() {
      disposed = true;
      inFlight?.abort();
    },
  };
}
