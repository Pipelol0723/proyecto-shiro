/**
 * El turno propio: el que abre Shiro sin que el dueño escriba (ADR 0036 §1,
 * §7, §9 y §10). Es un turno más de la cola, con origen `shiro` y con el
 * disparo que lo motivó.
 *
 * Antes de abrirlo comprueba, por este orden, que el regulador admite ese tipo
 * de disparo, que el tope de gasto no se alcanzó (y que se sabe cuánto se lleva
 * gastado), que hay algún cliente conectado y que la cola está vacía. Si algo
 * no se cumple, no hay turno ni evento.
 *
 * Por dentro no se parece al turno del dueño:
 * - No pasa por el router: el modelo lo fija `initiative.voice`. Si falla, no
 *   se prueba el otro.
 * - No lleva herramientas (hasta IN-8).
 * - El modelo puede callar (`silent`): entonces no se entrega texto ni voz y
 *   no se guarda nada en la memoria.
 * - Falla en silencio: una línea en el log y `failed`. Sin `llm:failed` y sin
 *   la frase de error, porque nadie preguntó nada.
 * - Se descarta si llega cualquier otra cosa antes de entregar el texto.
 * - Lo que dice se emite y se guarda con su origen y su disparo. No se guarda
 *   ninguna entrada del dueño.
 *
 * Lo llama `spontaneous.ts`, que aplica antes las reglas de presencia, el
 * intervalo mínimo y el juicio barato. Los encargos (recordatorios) llegan
 * con IN-6.
 */

import { randomUUID } from 'node:crypto';
import {
  localDay,
  turnTrigger,
  type EventMap,
  type IEventBus,
  type ILLMModule,
  type ITTSModule,
  type LLMResponse,
  type Logger,
  type Note,
  type SpontaneousKind,
  type TurnOutcome,
} from '@proyecto-shiro/core';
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
  formatOwnTurn,
  lastOwnComments,
  motiveKind,
  motiveOccasion,
  OWN_TURN_PROMPT,
  type Motive,
} from './own-turn-context.js';
import type { Regulation } from './regulator.js';

/** Por qué no se abrió un turno propio. */
export type OwnTurnSkip = 'regulator' | 'cap' | 'cap-unknown' | 'no-client' | 'busy';

export type OwnTurnResult =
  { opened: false; reason: OwnTurnSkip } | { opened: true; turnId: string; outcome: TurnOutcome };

export interface OwnTurnOptions {
  bus: IEventBus<EventMap>;
  /** La cola del servidor: la misma por la que pasan los turnos del dueño. */
  turns: TurnQueue;
  /** El regulador vigente (ADR 0036 §8). Se consulta en cada intento. */
  regulation: () => Regulation;
  /** Cómo va el gasto de los turnos propios frente a su tope (§9). */
  capStatus: () => CapStatus;
  /** Cuántos clientes hay conectados (§10). */
  clientCount: () => number;
  /** Qué modelo escribe lo que Shiro dice por su cuenta (`initiative.voice`). */
  voice: 'cloud' | 'local';
  llmCloud: ILLMModule;
  llmLocal: ILLMModule;
  /** La memoria de los turnos privados: lo espontáneo no se dice en público. */
  memory: TurnMemory;
  memoryReads: MemoryReadsConfig;
  tts: ITTSModule;
  audioCache: AudioCache | undefined;
  systemPrompt: string;
  userId: string;
  simulationSpeed: number;
  logger: Logger;
  usage?: UsageMeter;
  /** Un turno acaba de entregar su texto sobre ese apunte (ADR 0037 §5). */
  onNoteRaised?: (note: Note) => void;
  /**
   * Lo que los sentidos saben ahora, para los datos del momento (ADR 0038
   * §5). Sin ella, nada. No lanza: de los fallos se ocupa quien la crea.
   */
  senseLines?: () => readonly string[];
  /** Para los tests. Sin ella, `() => new Date()`. */
  now?: () => Date;
}

/**
 * Intenta abrir un turno propio por un disparo. Resuelve cuando el turno
 * acaba, o enseguida si no se abre. No rechaza.
 */
export type OwnTurn = (motive: Motive) => Promise<OwnTurnResult>;

export function createOwnTurn(options: OwnTurnOptions): OwnTurn {
  const {
    bus,
    turns,
    voice,
    memory,
    memoryReads,
    tts,
    audioCache,
    systemPrompt,
    userId,
    simulationSpeed,
    now = () => new Date(),
  } = options;
  const logger = options.logger.child({ module: 'OwnTurn' });
  const llm = voice === 'local' ? options.llmLocal : options.llmCloud;
  const skip = (kind: SpontaneousKind, reason: OwnTurnSkip): OwnTurnResult => {
    logger.debug('no se abre un turno propio', { kind, reason });
    return { opened: false, reason };
  };

  return async (motive) => {
    const kind = motiveKind(motive);
    const occasion = motiveOccasion(motive);
    const note = typeof motive === 'string' ? undefined : motive.note;
    // Del más barato al más caro. Con la iniciativa apagada el regulador no
    // admite ningún tipo y no se mira nada más.
    const { kinds } = options.regulation();
    if (!kinds.has(kind) || !kinds.has(occasion)) return skip(kind, 'regulator');
    const cap = options.capStatus();
    if (cap === 'reached') return skip(kind, 'cap');
    // Sin saber cuánto se lleva gastado, no se gasta más.
    if (cap === 'unknown') return skip(kind, 'cap-unknown');
    if (options.clientCount() === 0) return skip(kind, 'no-client');
    // Lo espontáneo solo entra con la cola vacía (§1). De aquí a `enqueue` no
    // hay ninguna espera: nadie se cuela entre la comprobación y la entrada.
    if (!turns.idle()) return skip(kind, 'busy');

    const turnId = randomUUID();
    const trigger = turnTrigger(kind);
    const origin = 'shiro' as const;
    const outcome = await turns.enqueue({
      turnId,
      origin,
      userId,
      trigger,
      run: async (signals, { scope }) => {
        // Con un modo público puesto no se abre ningún turno propio (§6, regla
        // 6). Si aun así este nació público, se descarta sin dejar rastro.
        if (scope === 'public') return 'cancelled';
        // Hasta entregar el texto, cualquier otra cosa que llegue descarta el
        // turno sin dejar rastro: una cancelación, un mensaje del dueño o un
        // aviso del sistema.
        const stop = AbortSignal.any([signals.cancelled, signals.ownerMovedOn, signals.displaced]);
        if (stop.aborted) return 'cancelled';
        const { memoryContext, lastOwnerMessageAt, recent, hasPublic } = await fetchContext(
          memory,
          undefined,
          userId,
          undefined,
          memoryReads,
          logger,
        );
        if (stop.aborted) return 'cancelled';

        const currentTime = now();
        const moment = formatMoment({
          now: currentTime,
          ...(lastOwnerMessageAt !== undefined ? { lastOwnerMessageAt } : {}),
          senses: options.senseLines?.() ?? [],
        });
        const ownTurn = formatOwnTurn({
          motive,
          ownComments: lastOwnComments(recent),
          today: localDay(currentTime),
        });
        // Lo que cambia en cada turno va al final, como en el turno del dueño.
        const context = [...(memoryContext === '' ? [] : [memoryContext]), moment, ownTurn].join(
          '\n\n',
        );
        // Desde aquí el turno puede gastar: el medidor se cierra acabe como
        // acabe, que una llamada que calló o falló se cobró igual.
        const usage = options.usage?.forTurn(origin);
        try {
          const startedAt = Date.now();
          let response: LLMResponse;
          try {
            response = await llm.generate({
              text: OWN_TURN_PROMPT,
              systemPrompt,
              userId,
              context,
              allowSilent: true,
              signal: stop,
              ...(usage !== undefined ? { onUsage: usage.onLLM } : {}),
            });
          } catch (err) {
            if (stop.aborted) return 'cancelled';
            logger.warn('el turno propio falla en silencio: el modelo no contestó', {
              err,
              turnId,
              kind,
            });
            return 'failed';
          }
          const latencyMs = Date.now() - startedAt;
          if (stop.aborted) return 'cancelled';
          if (response.silent === true) return 'silent';
          const { text, emotion = 'neutral' } = response;
          // Un texto vacío sin `silent` es una respuesta cortada, no una
          // decisión de callar.
          if (text.trim() === '') {
            logger.warn('el turno propio falla en silencio: el modelo devolvió un texto vacío', {
              turnId,
              kind,
            });
            return 'failed';
          }

          // La marca de origen (§7): lo mismo que lleva el mensaje en el bus se
          // guarda con la entrada.
          const metadata = { emotion, tier: voice, latencyMs, origin, trigger };
          await bus.emit('llm:responded', { text, userId, turnId, ...metadata });
          if (note !== undefined) {
            try {
              options.onNoteRaised?.(note);
            } catch (err) {
              logger.warn('no se pudo anotar que el apunte se sacó', { err, turnId, kind });
            }
          }
          try {
            await memory.save({
              id: randomUUID(),
              role: 'assistant',
              text,
              timestamp: new Date().toISOString(),
              userId,
              // Con memoria pública en el contexto, el repaso se la salta
              // (ADR 0037 §3).
              metadata: hasPublic ? { ...metadata, unreviewable: true } : metadata,
            });
          } catch (err) {
            logger.warn('no se pudo guardar el turno propio', { err, turnId });
          }

          // Con el texto ya entregado, un aviso del sistema que llegue espera
          // su turno; solo el dueño o una cancelación le quitan la voz.
          const mute = AbortSignal.any([signals.cancelled, signals.ownerMovedOn]);
          const muted = await dispatchTTS(
            bus,
            usage?.meterTTS(tts) ?? tts,
            audioCache,
            text,
            emotion,
            userId,
            turnId,
            simulationSpeed,
            logger,
            undefined,
            mute,
          );
          return muted && signals.cancelled.aborted ? 'cancelled' : 'replied';
        } finally {
          await usage?.finish();
        }
      },
    });
    logger.info(`turno propio (${kind}): ${outcome}`, { turnId });
    return { opened: true, turnId, outcome };
  };
}
