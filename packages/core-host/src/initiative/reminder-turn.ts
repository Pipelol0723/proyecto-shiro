/**
 * El turno que dice recordatorios (ADR 0036 §3, §6, §7 y §9). Es un turno
 * propio, con origen `shiro` y el disparo `reminder`, pero no es espontáneo:
 * es un encargo, lo pidió el dueño y **se dice siempre**. Por eso no se parece
 * a `own-turn.ts`:
 *
 * - No mira el regulador, ni si hay clientes, ni si la cola está vacía:
 *   cuándo se abre lo decide quien llama (`reminder-runner.ts`).
 * - El modelo no puede callar. Si falla o devuelve un texto vacío, el aviso
 *   sale con un texto fijo («Recordatorio: …») en ese mismo turno, marcado
 *   `fallback`. Si su respuesta se salta algún aviso, ese se añade al final
 *   con el mismo texto fijo.
 * - Con el tope de gasto alcanzado, o sin saber cuánto se lleva gastado, no
 *   llama al modelo: texto fijo y la voz del sistema, que es gratis (sin ella,
 *   solo texto).
 * - Solo lo paran el dueño (otro mensaje suyo, antes de entregar el texto) o
 *   una cancelación. Un aviso del sistema que llegue espera su turno: no mira
 *   `displaced`.
 * - Un recordatorio que el dueño canceló entretanto ya no se dice
 *   (`stillWanted`).
 *
 * Un encargo se da por dicho cuando su texto se entrega (§6): `said` lleva
 * los que se dijeron, acabe como acabe el turno.
 */

import { randomUUID } from 'node:crypto';
import {
  turnTrigger,
  type EventMap,
  type IEventBus,
  type ILLMModule,
  type ITTSModule,
  type LLMResponse,
  type Logger,
  type TurnOutcome,
} from '@proyecto-shiro/core';
import type { Reminder } from '@proyecto-shiro/core/node';
import type { AudioCache } from '../audio/audio-cache.js';
import type { TurnMemory } from '../memory/memory-views.js';
import {
  dispatchTTS,
  fetchContext,
  type MemoryReadsConfig,
} from '../pipeline/conversation-flow.js';
import { formatMoment } from '../pipeline/moment-context.js';
import type { TurnQueue } from '../pipeline/turn-queue.js';
import type { CapStatus, UsageMeter } from '../usage/usage-meter.js';
import {
  fixedReminderText,
  formatReminderTurn,
  REMINDER_TURN_PROMPT,
  unmentionedReminders,
} from './reminder-turn-context.js';

export interface ReminderTurnOptions {
  bus: IEventBus<EventMap>;
  turns: TurnQueue;
  /** Cómo va el gasto de los turnos propios frente a su tope. */
  capStatus: () => CapStatus;
  /** El modelo que redacta el aviso (`initiative.voice`). */
  voice: 'cloud' | 'local';
  llmCloud: ILLMModule;
  llmLocal: ILLMModule;
  /** La memoria de los turnos privados: con un modo público los avisos esperan. */
  memory: TurnMemory;
  memoryReads: MemoryReadsConfig;
  tts: ITTSModule;
  /** Voz del sistema para decir el aviso sin gastar cuando se alcanza el tope. */
  freeTts?: ITTSModule;
  audioCache: AudioCache | undefined;
  systemPrompt: string;
  userId: string;
  simulationSpeed: number;
  logger: Logger;
  usage?: UsageMeter;
  /**
   * Lo que los sentidos saben ahora, para los datos del momento (ADR 0038
   * §5). Sin ella, nada. No lanza: de los fallos se ocupa quien la crea.
   */
  senseLines?: () => readonly string[];
  now?: () => Date;
}

export interface ReminderTurnRequest {
  /** Los avisos que hay que decir, ya en orden. */
  reminders: readonly Reminder[];
  /** Si la voz está silenciada, solo se entrega el texto. */
  muted: boolean;
  /** Comprueba si el dueño canceló el aviso entretanto. */
  stillWanted: (id: string) => boolean;
  /**
   * Se llama en cuanto el texto sale, antes de la voz: quien abre el turno
   * mira ahí si había alguien delante (§6).
   */
  onDelivered?: (delivery: ReminderDelivery) => void;
}

/** Lo que salió en el chat. */
export interface ReminderDelivery {
  turnId: string;
  text: string;
  /** Los avisos que lleva ese texto. */
  said: readonly Reminder[];
}

export interface ReminderTurnResult {
  turnId: string;
  outcome: TurnOutcome;
  /** Los avisos cuyo texto se entregó, aunque el dueño haya parado la voz. */
  said: readonly Reminder[];
  /** Cancelación del turno, mensaje nuevo del dueño o lote vacío. */
  stoppedBy?: 'cancel' | 'owner' | 'empty';
}

/** Dice unos recordatorios en un turno. Resuelve cuando el turno acaba. No rechaza. */
export type ReminderTurn = (request: ReminderTurnRequest) => Promise<ReminderTurnResult>;

export function createReminderTurn(options: ReminderTurnOptions): ReminderTurn {
  const {
    bus,
    turns,
    capStatus,
    voice,
    memory,
    memoryReads,
    tts,
    freeTts,
    audioCache,
    systemPrompt,
    userId,
    simulationSpeed,
    now = () => new Date(),
  } = options;
  const logger = options.logger.child({ module: 'ReminderTurn' });
  const llm = voice === 'local' ? options.llmLocal : options.llmCloud;
  const origin = 'shiro' as const;
  const trigger = turnTrigger('reminder');

  return async ({ reminders, muted, stillWanted, onDelivered }) => {
    const turnId = randomUUID();
    let said: readonly Reminder[] = [];
    let stoppedBy: ReminderTurnResult['stoppedBy'];
    try {
      const outcome = await turns.enqueue({
        turnId,
        origin,
        userId,
        trigger,
        run: async (signals, { scope }) => {
          // Con un modo público puesto los avisos esperan (ADR 0036 §6). Si
          // aun así este turno nació público, no dice nada: quien lo abrió
          // deja sus avisos en pendientes.
          if (scope === 'public') {
            stoppedBy = 'cancel';
            return 'cancelled';
          }
          const stop = AbortSignal.any([signals.cancelled, signals.ownerMovedOn]);
          const cancel = (): 'cancelled' => {
            stoppedBy = signals.cancelled.aborted ? 'cancel' : 'owner';
            return 'cancelled';
          };
          const empty = (): 'cancelled' => {
            stoppedBy = 'empty';
            return 'cancelled';
          };
          if (stop.aborted) return cancel();
          let wanted = reminders.filter(({ id }) => stillWanted(id));
          if (wanted.length === 0) return empty();

          const underCap = capStatus() === 'under';
          const usage = underCap ? options.usage?.forTurn(origin) : undefined;
          try {
            let latencyMs = 0;
            let carriedPublic = false;
            let reply: Pick<EventMap['llm:responded'], 'text' | 'emotion' | 'tier' | 'fallback'>;
            if (underCap) {
              const { memoryContext, lastOwnerMessageAt, hasPublic } = await fetchContext(
                memory,
                undefined,
                userId,
                undefined,
                memoryReads,
                logger,
              );
              carriedPublic = hasPublic;
              if (stop.aborted) return cancel();
              const at = now();
              const moment = formatMoment({
                now: at,
                ...(lastOwnerMessageAt !== undefined ? { lastOwnerMessageAt } : {}),
                senses: options.senseLines?.() ?? [],
              });
              const context = [
                ...(memoryContext === '' ? [] : [memoryContext]),
                moment,
                formatReminderTurn({ reminders: wanted, now: at }),
              ].join('\n\n');
              const startedAt = Date.now();
              let response: LLMResponse | undefined;
              try {
                response = await llm.generate({
                  text: REMINDER_TURN_PROMPT,
                  systemPrompt,
                  userId,
                  context,
                  signal: stop,
                  ...(usage !== undefined ? { onUsage: usage.onLLM } : {}),
                });
              } catch (err) {
                if (stop.aborted) return cancel();
                logger.warn('el modelo falló al redactar los recordatorios', { err, turnId });
              }
              latencyMs = Date.now() - startedAt;
              if (stop.aborted) return cancel();
              const remaining = wanted.filter(({ id }) => stillWanted(id));
              if (response?.text.trim() === '') {
                logger.warn('el modelo devolvió un texto vacío para los recordatorios', { turnId });
              }
              if (remaining.length === 0) return empty();
              if (remaining.length !== wanted.length) {
                wanted = remaining;
                reply = { text: fixedReminderText(wanted), emotion: 'neutral' };
              } else if (response === undefined || response.text.trim() === '') {
                reply = { text: fixedReminderText(wanted), emotion: 'neutral', fallback: true };
              } else {
                // Lo que el modelo se haya saltado sale igual, con el texto fijo (§7).
                const missing = unmentionedReminders(response.text, wanted);
                if (missing.length > 0) {
                  logger.warn('el modelo no mencionó todos los recordatorios', {
                    turnId,
                    missing: missing.length,
                  });
                }
                reply = {
                  text:
                    missing.length === 0
                      ? response.text
                      : `${response.text.trim()} ${fixedReminderText(missing)}`,
                  emotion: response.emotion ?? 'neutral',
                  tier: voice,
                };
              }
            } else {
              reply = { text: fixedReminderText(wanted), emotion: 'neutral' };
            }

            if (stop.aborted) return cancel();
            const { text, ...tags } = reply;
            const metadata = { ...tags, latencyMs, origin, trigger };
            await bus.emit('llm:responded', { text, userId, turnId, ...metadata });
            said = wanted;
            onDelivered?.({ turnId, text, said });
            try {
              await memory.save({
                id: randomUUID(),
                role: 'assistant',
                text,
                timestamp: new Date().toISOString(),
                userId,
                // Con memoria pública en el contexto, el repaso se la salta
                // (ADR 0037 §3).
                metadata: carriedPublic ? { ...metadata, unreviewable: true } : metadata,
              });
            } catch (err) {
              logger.warn('no se pudo guardar el turno de recordatorios', { err, turnId });
            }

            const voiceModule = underCap ? (usage?.meterTTS(tts) ?? tts) : freeTts;
            const silenced = await dispatchTTS(
              bus,
              voiceModule ?? tts,
              audioCache,
              text,
              reply.emotion,
              userId,
              turnId,
              simulationSpeed,
              logger,
              undefined,
              muted || voiceModule === undefined ? AbortSignal.abort() : stop,
            );
            return silenced && signals.cancelled.aborted ? cancel() : 'replied';
          } finally {
            await usage?.finish();
          }
        },
      });
      logger.info(`turno de recordatorios: ${outcome}`, { turnId });
      // Si falló después de entregar el texto, lo dicho consta igual.
      if (outcome === 'failed') return { turnId, outcome, said };
      if (outcome === 'cancelled') stoppedBy ??= 'cancel';
      return { turnId, outcome, said, ...(stoppedBy !== undefined ? { stoppedBy } : {}) };
    } catch (err) {
      logger.warn('no se pudo encolar el turno de recordatorios', { err, turnId });
      return { turnId, outcome: 'failed', said: [] };
    }
  };
}
