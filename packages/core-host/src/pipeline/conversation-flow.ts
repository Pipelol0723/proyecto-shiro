/**
 * Pipeline conversacional real — sustituye al `wireMockConversationFlow`
 * del PR 3 cuando todos los módulos (LLM local, LLM cloud, router, memoria)
 * son implementaciones reales.
 *
 * Cada `user:message` abre un turno que pasa por la cola (`turn-queue.ts`,
 * ADR 0036 §1): se atiende uno a la vez, así que el segundo mensaje ve la
 * respuesta del primero.
 *
 * Flujo por turno:
 *   user:message → turn:accepted → (espera su sitio en la cola)
 *     → memory.save (user)  [fire-and-forget, en paralelo con todo lo siguiente]
 *     → router.route() → router:routed
 *     → memory.getRecent + searchSemantic (con timeout) → context string
 *     → llm.generate(context) → llm:responded
 *     → memory.save (assistant)
 *     → (transitional) tts:audio-ended simulado por duración del texto
 *     → turn:ended
 *
 * El save del user msg no bloquea el resto: el WAL local (SQLite síncrono)
 * captura la entrada en sub-ms y el push a Letta vive en background. Para
 * el reply del assistant sí esperamos: si el usuario manda dos turnos muy
 * seguidos, el `getRecent` del segundo necesita ver el reply del primero
 * en Letta.
 *
 * Errores de memoria nunca rompen el turno — el WAL del MemoryManager
 * garantiza que el user msg ya quedó en SQLite incluso si Letta hace
 * timeout. Si los reads de memoria tardan más del timeout, el turno
 * procede con los datos del momento aunque falten los recuerdos.
 *
 * Cuando llegue el TTS real (hito posterior), el simulado de
 * `tts:audio-ended` se elimina — el módulo TTS lo emitirá cuando
 * termine la reproducción real.
 *
 * Ver ADR 0016 (wiring) y ADR 0017 (memoria, sección "Recuperación").
 */

import { randomUUID } from 'node:crypto';
import {
  classifyTurnFailure,
  isOwnTurnEntry,
  isReminderEntry,
  localDay,
} from '@proyecto-shiro/core';
import type {
  EventMap,
  IEventBus,
  ITTSModule,
  LLMResponse,
  LoadedModules,
  Logger,
  MemoryEntry,
  MemoryScope,
  Note,
  TurnOrigin,
  TurnOutcome,
} from '@proyecto-shiro/core';
import type { AudioCache } from '../audio/audio-cache.js';
import type { TurnMemory } from '../memory/memory-views.js';
import { formatTurnNotes, pickTurnNotes } from '../notes/turn-notes.js';
import type { TurnUsage, UsageMeter } from '../usage/usage-meter.js';
import { buildToolDefs, makeToolExecutor } from './tool-loop.js';
import { TurnTiming, formatTurnTiming } from './turn-timing.js';
import { createApprovalGate } from './approval-gate.js';
import { formatMoment } from './moment-context.js';
import { createTurnQueue, type TurnQueue, type TurnSignals } from './turn-queue.js';

export interface MemoryReadsConfig {
  /** Cantidad de turnos cronológicos recientes a inyectar como contexto. */
  recentLimit: number;
  /** Cantidad de turnos semánticos relevantes a inyectar (si Letta está). */
  semanticLimit: number;
  /** Timeout máximo para las llamadas de lectura de memoria en el hot path. */
  timeoutMs: number;
}

export interface WireConversationFlowOptions {
  bus: IEventBus<EventMap>;
  modules: LoadedModules;
  /**
   * System prompt pre-construido a partir del personaje. Se reusa
   * turn a turn sin recomputar (lo construye `buildSystemPrompt`
   * en bootstrap).
   */
  systemPrompt: string;
  logger: Logger;
  /**
   * Reloj del servidor: de él salen la hora del mensaje del dueño y los datos
   * del momento que lleva el contexto. Existe para los tests; por defecto, la
   * hora del sistema.
   */
  now?: () => Date;
  /**
   * Escala los timers internos del TTS simulado (solo cuando NO hay
   * `audioCache` configurado, es decir, en tests legacy sin TTS real).
   * 1 = duración humana. 0 = inmediato (tests). Default 1.
   */
  simulationSpeed?: number;
  /**
   * Parámetros de lectura de memoria. Si se omite, defaults seguros
   * (5/3/1500ms) — pero el bootstrap real los toma del YAML vía
   * `MemoryManager.getPipelineConfig()`.
   */
  memoryReads?: MemoryReadsConfig;
  /**
   * La memoria de un turno según su ámbito (ADR 0037 §6): la vista privada o
   * la pública. Sin ella, todos los turnos usan `modules.memory`, que cuenta
   * como privada; un turno público falla entonces sin guardar nada.
   */
  memoryFor?: (scope: MemoryScope) => TurnMemory;
  /**
   * Los apuntes abiertos, para el contexto del turno (ADR 0037 §4). Sin ella,
   * el turno va sin apuntes. Un turno público no los lleva nunca.
   */
  openNotes?: () => readonly Note[];
  /**
   * Lo que los sentidos saben ahora, para los datos del momento (ADR 0038
   * §5). Sin ella, nada. Un turno público no la pide: trae lo de todos los
   * sentidos, también lo de los privados (§4). No lanza: de los fallos se
   * ocupa quien la crea.
   */
  senseLines?: () => readonly string[];
  /**
   * Lo mismo, solo de los sentidos públicos (ADR 0039 §2): es la que pide un
   * turno público. Sin ella, un turno público va sin nada de los sentidos.
   */
  publicSenseLines?: () => readonly string[];
  /**
   * Cache de buffers de audio TTS + origin HTTP del server. Cuando se
   * pasa, el pipeline sintetiza con `modules.tts`, cachea el buffer y
   * emite `tts:audio { url, audioId, mimeType }`. El cliente reproduce
   * y emite `tts:audio-ended`. Cuando NO se pasa (tests legacy), cae
   * al simulador que dispara `tts:audio-ended` tras un delay (mantiene
   * compatibilidad con tests existentes mientras se migra).
   */
  audioCache?: AudioCache;
  /**
   * La cola de turnos del servidor (ADR 0036 §1). El arranque pasa la suya,
   * para que por ella pasen también los avisos del sistema, y es él quien la
   * cierra. Si se omite, el flujo crea una y la cierra al cerrarse.
   */
  turns?: TurnQueue;
  /**
   * El medidor de gasto (ADR 0036 §9): con él, cada turno del dueño anota lo
   * que consumen su modelo y su voz. Si se omite, no se anota nada.
   */
  usage?: UsageMeter;
}

/** Cuántos audios se recuerdan a la espera de que un cliente diga que suenan. */
const MAX_PENDING_FIRST_AUDIO = 20;

/** Un `messageId` vacío o más largo que esto no se devuelve: lo pone un cliente. */
const MAX_MESSAGE_ID_LENGTH = 128;

const FALLBACK_RESPONSE = 'Algo salió mal procesando tu mensaje. ¿Lo intentas de nuevo?';
const MIN_SIMULATED_TTS_MS = 2_200;
const MS_PER_CHARACTER = 45;

const DEFAULT_MEMORY_READS: MemoryReadsConfig = {
  recentLimit: 5,
  semanticLimit: 3,
  timeoutMs: 1_500,
};

/**
 * Suscribe el handler de `user:message` que ejecuta el turno real.
 * Devuelve `unsubscribe` para limpieza en tests y shutdown.
 */
export function wireConversationFlow(options: WireConversationFlowOptions): () => void {
  const {
    bus,
    modules,
    systemPrompt,
    logger,
    now = () => new Date(),
    simulationSpeed = 1,
    memoryReads = DEFAULT_MEMORY_READS,
    openNotes,
    senseLines,
    publicSenseLines,
    audioCache,
  } = options;
  const child = logger.child({ module: 'ConversationFlow' });
  const memoryFor = options.memoryFor ?? ((): TurnMemory => modules.memory);
  // Cuándo empezó el turno anterior de cada dueño, para decirle al modelo
  // cuánto hace de su último mensaje sin leer la memoria otra vez. Un turno
  // público solo cuenta los mensajes públicos (ADR 0037 §6); uno privado los
  // cuenta todos.
  const lastOwnerMessageByUser = new Map<string, Date>();
  const lastPublicOwnerMessageByUser = new Map<string, Date>();
  // Suscripción al `tts:cancel` del cliente: invalida el audioId en el
  // cache para que cualquier fetch en vuelo desde otro cliente reciba 410.
  // Esta lista se usa para limpiar al disposer.
  const unsubscribers: (() => void)[] = [];

  // Gate de aprobación de tools `confirm` (ADR 0022 §4). Se crea una vez
  // (una sola suscripción al bus); cada turno que invoque una tool confirm
  // lo reutiliza. `dispose` limpia al shutdown.
  const approvalGate = createApprovalGate(bus, child);
  unsubscribers.push(() => {
    approvalGate.dispose();
  });

  // Cola única de turnos (ADR 0036 §1): uno a la vez. La que llega de fuera
  // la cierra quien la creó.
  const turns = options.turns ?? createTurnQueue({ bus, logger: child });
  if (options.turns === undefined) {
    unsubscribers.push(() => {
      turns.dispose();
    });
  }

  if (audioCache !== undefined) {
    unsubscribers.push(
      bus.on('tts:cancel', (p) => {
        const removed = audioCache.invalidate(p.audioId);
        if (removed) child.debug(`tts:cancel invalidó ${p.audioId}`);
      }),
    );
  }

  // Audios emitidos de los que aún no se sabe cuándo empezaron a sonar. El
  // cliente lo dice con `tts:audio-started` y aquí queda en el log la
  // latencia hasta el primer audio, que es la que nota quien escucha.
  const awaitingFirstAudio = new Map<string, { turnId: string; timing: TurnTiming }>();
  const trackFirstAudio = (audioId: string, turnId: string, timing: TurnTiming): void => {
    awaitingFirstAudio.set(audioId, { turnId, timing });
    // Un cliente silenciado nunca avisa: lo más antiguo se olvida.
    for (const stale of awaitingFirstAudio.keys()) {
      if (awaitingFirstAudio.size <= MAX_PENDING_FIRST_AUDIO) break;
      awaitingFirstAudio.delete(stale);
    }
  };
  const unsubscribeFirstAudio = bus.on('tts:audio-started', (payload) => {
    const pending = awaitingFirstAudio.get(payload.audioId);
    if (pending === undefined) return;
    awaitingFirstAudio.delete(payload.audioId);
    child.info(
      `turno ${pending.turnId}: primer audio a los ${String(pending.timing.elapsedMs())} ms`,
    );
  });
  // Un audio cancelado ya no va a «empezar a sonar». `tts:audio-ended` NO
  // sirve para olvidarlo: con varios clientes conectados, uno silenciado (o
  // al que el navegador no deja reproducir) lo da por terminado al instante,
  // antes de que suene en otro. Lo que nadie llegue a reproducir lo retira el
  // tope de `MAX_PENDING_FIRST_AUDIO`.
  unsubscribers.push(
    bus.on('tts:cancel', (payload) => {
      awaitingFirstAudio.delete(payload.audioId);
    }),
  );

  /**
   * Un turno del dueño, de principio a fin. Lo llama la cola cuando le toca.
   * `startTime` es cuándo llegó el mensaje y `timing` corre desde entonces:
   * lo que el turno esperó en la cola cuenta en su latencia. `scope` es el
   * ámbito que la cola le selló al aceptarlo (ADR 0037 §6).
   */
  const runUserTurn = async (
    payload: EventMap['user:message'],
    userEntryId: string,
    startTime: number,
    timing: TurnTiming,
    signals: TurnSignals,
    usage: TurnUsage | undefined,
    scope: MemoryScope,
  ): Promise<TurnOutcome> => {
    const isPublic = scope === 'public';
    const memory = memoryFor(scope);
    // Un turno público con una memoria que no es la vista pública leería y
    // guardaría lo privado: se corta antes de tocar nada.
    if (isPublic && memory.scope !== 'public') {
      throw new Error('un turno público necesita la vista pública de la memoria');
    }
    const tts = usage?.meterTTS(modules.tts) ?? modules.tts;
    // Una copia: el turno conserva su hora aunque el reloj devuelva siempre
    // el mismo objeto y lo mueva.
    const turnStartedAt = new Date(now().getTime());
    const previousOwnerMessageAt = (
      isPublic ? lastPublicOwnerMessageByUser : lastOwnerMessageByUser
    ).get(payload.userId);
    lastOwnerMessageByUser.set(payload.userId, turnStartedAt);
    if (isPublic) lastPublicOwnerMessageByUser.set(payload.userId, turnStartedAt);

    // El audio se apunta antes de emitirse: así cuenta también el aviso de
    // un cliente que empiece a sonar al instante.
    const onAudio = (audioId: string): void => {
      trackFirstAudio(audioId, userEntryId, timing);
    };
    // Cancelado (ADR 0036 §2): el turno no entrega nada más. Se mira después
    // de cada espera. Una función, no una lectura directa: TypeScript daría
    // por hecho que la señal sigue como en la comprobación anterior.
    const cancelled = (): boolean => signals.cancelled.aborted;
    const endCancelled = (): TurnOutcome => {
      child.info(`turno ${userEntryId} cancelado`);
      return 'cancelled';
    };
    // La voz no sale si el turno se canceló ni si el dueño lo dejó atrás
    // (ADR 0036 §1): mandó otro mensaje y ya no espera oír esta respuesta.
    const mute = AbortSignal.any([signals.cancelled, signals.ownerMovedOn]);

    // 0. Persistir el user msg al WAL — fire-and-forget. `local.save`
    //    dentro del MemoryManager es síncrono, así que SQLite ya tiene
    //    la entrada antes de continuar con el router; el push HTTP a
    //    Letta corre en paralelo con el resto del turno y, si falla,
    //    el drainer lo recupera. Esto le ahorra al usuario los ~100-300ms
    //    del push a Letta en el hot path.
    //
    //    El mensaje actual no entra en su propio contexto: el contexto
    //    es lo previo y el mensaje va aparte, como `request.text`. Como
    //    al leer ya está guardado, se excluye por su id.
    //
    //    Se guarda ahora, al empezar el turno, y no al llegar el mensaje
    //    (ADR 0036 §1): así un mensaje que espera en la cola no entra en el
    //    contexto del turno anterior, y en la memoria queda después de su
    //    respuesta.
    void persistEntry(memory, child, {
      id: userEntryId,
      role: 'user',
      text: payload.text,
      timestamp: turnStartedAt.toISOString(),
      userId: payload.userId,
    });
    // Cancelado mientras esperaba en la cola: su mensaje queda guardado y
    // nada más.
    if (cancelled()) return endCancelled();

    try {
      // 1. Router decide el tier.
      const tier = await timing.measure('route', () =>
        modules.router.route({
          text: payload.text,
          userId: payload.userId,
        }),
      );
      if (cancelled()) return endCancelled();
      await bus.emit('router:routed', { tier, userId: payload.userId, turnId: userEntryId });

      // 2. Lectura de memoria con timeout. El bloque que cambia en cada turno
      //    va al final para que la memoria pueda aprovechar la caché del prompt.
      const { memoryContext, lastOwnerMessageAt, hasPublic } = await timing.measure('context', () =>
        fetchContext(memory, payload.text, payload.userId, userEntryId, memoryReads, child),
      );
      if (cancelled()) return endCancelled();
      const today = localDay(turnStartedAt);
      let notesBlock = '';
      // Los apuntes salen de la conversación privada: un turno público va sin
      // ellos (ADR 0037 §6).
      if (!isPublic) {
        try {
          notesBlock = formatTurnNotes(pickTurnNotes(openNotes?.() ?? [], today), today);
        } catch (err) {
          child.warn('no se pudieron preparar los apuntes del turno', { err });
        }
      }
      const moment = formatMoment({
        now: turnStartedAt,
        lastOwnerMessageAt: previousOwnerMessageAt ?? lastOwnerMessageAt,
        // Por construcción y no por filtro: un turno público no llama a la
        // función que trae lo de los sentidos privados.
        senses: (isPublic ? publicSenseLines : senseLines)?.() ?? [],
      });
      const context = [memoryContext, notesBlock, moment]
        .filter((block) => block !== '')
        .join('\n\n');

      // 3. LLM correspondiente responde. Si el tier es cloud y el slot cloud
      //    falla (típico: sin ANTHROPIC_API_KEY, rate limit o red), caemos a
      //    local en vez de romper el turno — el README promete este fallback.
      //    Si el local también falla, lo recoge el catch externo (fallback).
      const llmRequest = {
        text: payload.text,
        systemPrompt,
        userId: payload.userId,
        context,
        // Cancelar el turno corta la llamada al modelo.
        signal: signals.cancelled,
        // Cada llamada al modelo anota lo que consumió (ADR 0036 §9).
        ...(usage !== undefined ? { onUsage: usage.onLLM } : {}),
      };
      let effectiveTier = tier;
      let recordedTool = false;
      let response: LLMResponse;
      try {
        // Loop tool-use (ADR 0022 §5): solo en cloud, solo si el slot cloud
        // lo soporta y hay tools registradas. El gate de permisos vive en
        // `makeToolExecutor` (auto ejecuta; confirm pasa por el
        // `approvalGate` → modal del cliente). El local no recibe tools
        // (ADR §5). Un turno público tampoco, hasta D-0 (ADR 0037 §6).
        if (
          !isPublic &&
          tier === 'cloud' &&
          typeof modules.llmCloud.generateWithTools === 'function' &&
          modules.tools.list().length > 0
        ) {
          const generateWithTools = modules.llmCloud.generateWithTools.bind(modules.llmCloud);
          // El tiempo de las tools y de sus aprobaciones cuenta como «llm».
          response = await timing.measure('llm', () =>
            generateWithTools(llmRequest, {
              tools: buildToolDefs(modules.tools),
              executeTool: makeToolExecutor(
                modules.tools,
                { logger: child, userId: payload.userId },
                child,
                approvalGate,
                // Persiste cada acción como turno `tool` (ADR 0022 §6).
                // Fire-and-forget vía el WAL, igual que user/assistant.
                (entry) => {
                  recordedTool = true;
                  void persistEntry(memory, child, entry);
                },
                // Si llega otro mensaje del dueño, un permiso pendiente se
                // da por rechazado: no para la cola cinco minutos. Si el
                // turno se cancela, tampoco empieza otra herramienta.
                {
                  id: userEntryId,
                  ownerMovedOn: signals.ownerMovedOn,
                  cancelled: signals.cancelled,
                },
              ),
            }),
          );
        } else {
          const llm = tier === 'local' ? modules.llmLocal : modules.llmCloud;
          response = await timing.measure('llm', () => llm.generate(llmRequest));
        }
        assertHasText(response);
      } catch (err) {
        // Un turno cancelado no pasa al otro modelo.
        if (tier !== 'cloud' || cancelled()) throw err;
        child.warn('LLM cloud falló — reintentando con local', { err });
        await bus.emit('llm:failed', {
          reason: classifyTurnFailure(err),
          tier: 'cloud',
          userId: payload.userId,
          turnId: userEntryId,
        });
        // Cancelado mientras salía el aviso: el modelo local no se llama.
        if (cancelled()) return endCancelled();
        effectiveTier = 'local';
        response = await timing.measure('llm', () => modules.llmLocal.generate(llmRequest));
        assertHasText(response);
      }

      // Lo que llega tarde de un turno cancelado se tira: ni se entrega ni
      // se guarda.
      if (cancelled()) return endCancelled();

      // 4. Emite la respuesta tipada. `LLMResponse.emotion` es opcional;
      //    si la implementación no la rellena, default a neutral.
      const latencyMs = Date.now() - startTime;
      const emotion = response.emotion ?? 'neutral';
      await bus.emit('llm:responded', {
        text: response.text,
        emotion,
        userId: payload.userId,
        tier: effectiveTier,
        latencyMs,
        turnId: userEntryId,
        origin: 'user',
      });
      child.debug(`turno completo en ${latencyMs}ms (tier=${effectiveTier})`);

      // 5. Persistir el assistant reply al WAL. Si el turno usó herramientas
      //    o llevaba memoria pública en su contexto, la respuesta se guarda
      //    marcada y el repaso de los apuntes se la salta (ADR 0037 §3).
      const reply = response;
      await timing.measure('persist', () =>
        persistEntry(memory, child, {
          id: randomUUID(),
          role: 'assistant',
          text: reply.text,
          timestamp: new Date().toISOString(),
          userId: payload.userId,
          metadata: {
            emotion,
            tier: effectiveTier,
            latencyMs,
            ...((recordedTool || hasPublic) && { unreviewable: true }),
          },
        }),
      );

      // 6. TTS: sintetiza, cachea, emite tts:audio (cliente reproduce y
      //    emitirá tts:audio-ended cuando termine). Si el cache no está
      //    configurado (tests legacy), cae al simulador. Cancelado o dejado
      //    atrás con el texto ya entregado, el texto se queda y la voz no sale.
      const muted = await timing.measure('tts', () =>
        dispatchTTS(
          bus,
          tts,
          audioCache,
          reply.text,
          emotion,
          payload.userId,
          userEntryId,
          simulationSpeed,
          child,
          onAudio,
          mute,
        ),
      );
      // Sin voz no hay tiempo «hasta la voz» que anotar: no mide sus tiempos
      // ni el turno cancelado ni el que el dueño dejó atrás.
      if (muted) return cancelled() ? endCancelled() : 'replied';
      await reportTurnTiming(bus, child, timing, {
        turnId: userEntryId,
        origin: 'user',
        userId: payload.userId,
        tier: effectiveTier,
      });
      return 'replied';
    } catch (err) {
      // Cancelado: lo que falle al cortarlo no es un fallo del turno, y no
      // hay frase de error.
      if (cancelled()) return endCancelled();
      const reason = classifyTurnFailure(err);
      // Una respuesta sin texto es un caso esperable: aviso, sin traza.
      if (reason === 'empty') child.warn('el modelo contestó sin texto, emitiendo fallback');
      else child.error('error procesando turno, emitiendo fallback', { err });
      // Un fallo de la nube ya se anunció arriba y el turno siguió en local:
      // lo que llega aquí es del modelo local o de un paso anterior a él.
      await bus.emit('llm:failed', {
        reason,
        tier: 'local',
        userId: payload.userId,
        turnId: userEntryId,
      });
      // Cancelado mientras salía el aviso: no hay frase de error.
      if (cancelled()) return endCancelled();
      const latencyMs = Date.now() - startTime;
      // La frase no la escribe ningún modelo: va sin `tier` y marcada.
      await bus.emit('llm:responded', {
        text: FALLBACK_RESPONSE,
        emotion: 'neutral',
        userId: payload.userId,
        latencyMs,
        turnId: userEntryId,
        origin: 'user',
        fallback: true,
      });
      const muted = await timing.measure('tts', () =>
        dispatchTTS(
          bus,
          tts,
          audioCache,
          FALLBACK_RESPONSE,
          'neutral',
          payload.userId,
          userEntryId,
          simulationSpeed,
          child,
          onAudio,
          mute,
        ),
      );
      if (muted) return cancelled() ? endCancelled() : 'failed';
      await reportTurnTiming(bus, child, timing, {
        turnId: userEntryId,
        origin: 'user',
        userId: payload.userId,
      });
      return 'failed';
    }
  };

  const unsubscribe = bus.on('user:message', async (payload) => {
    // El turno se acepta al llegar el mensaje y empieza cuando le toca. Su id
    // es el que tendrá el mensaje del dueño en la memoria.
    const turnId = randomUUID();
    const startTime = Date.now();
    // Cuánto tarda cada etapa (P-16). `startTime` sigue para `latencyMs`.
    const timing = new TurnTiming();
    // El id del mensaje lo pone un cliente: solo se devuelve un texto corto.
    const messageId: unknown = payload.messageId;
    const echoed =
      typeof messageId === 'string' &&
      messageId.length > 0 &&
      messageId.length <= MAX_MESSAGE_ID_LENGTH
        ? { messageId }
        : {};
    await turns.enqueue({
      turnId,
      origin: 'user',
      userId: payload.userId,
      ...echoed,
      run: async (signals, { scope }) => {
        const usage = options.usage?.forTurn('user');
        try {
          return await runUserTurn(payload, turnId, startTime, timing, signals, usage, scope);
        } finally {
          if (usage !== undefined) await usage.finish();
        }
      },
    });
  });

  return () => {
    unsubscribe();
    unsubscribeFirstAudio();
    for (const u of unsubscribers) u();
  };
}

/**
 * Una respuesta sin texto no se entrega: es un fallo del turno, con su motivo
 * (`empty`). Pasa cuando el modelo llega al tope de tokens antes de escribir
 * el texto, y a veces un modelo local contesta vacío sin más. Antes llegaba al
 * chat una burbuja vacía, sin voz y sin aviso.
 *
 * Si quien falla es la nube, el turno sigue con el modelo local, como con
 * cualquier otro fallo suyo.
 */
function assertHasText(response: LLMResponse): void {
  if (response.text.trim() !== '') return;
  throw Object.assign(new Error('el modelo contestó sin texto'), { failureReason: 'empty' });
}

/**
 * Deja en el log una línea con los tiempos del turno y los emite por el bus
 * (`turn:measured`). Va al final del turno, con la voz ya sintetizada. Sin
 * `tier`, el turno acabó con la frase de error.
 */
async function reportTurnTiming(
  bus: IEventBus<EventMap>,
  logger: Logger,
  timing: TurnTiming,
  turn: { turnId: string; origin: TurnOrigin; userId: string; tier?: 'local' | 'cloud' },
): Promise<void> {
  const { turnId, origin, userId, tier } = turn;
  // Medir no puede estropear un turno que ya se entregó: si algo falla aquí,
  // se queda en un aviso.
  try {
    const stages = timing.stages();
    const totalMs = timing.elapsedMs();
    logger.info(`turno ${turnId} (${tier ?? 'sin modelo'}): ${formatTurnTiming(stages, totalMs)}`);
    await bus.emit('turn:measured', {
      userId,
      turnId,
      origin,
      ...(tier !== undefined ? { tier } : {}),
      stages,
      totalMs,
    });
  } catch (err) {
    logger.warn('no se pudieron anotar los tiempos del turno', { err });
  }
}

/**
 * Persiste una entrada con manejo defensivo de errores. El WAL del
 * MemoryManager garantiza que SQLite escribe síncrono — un fallo aquí
 * sería excepcional (disco lleno, schema corrupto). Loguea pero no
 * propaga: el turno sigue.
 */
async function persistEntry(
  memory: Pick<TurnMemory, 'save'>,
  logger: Logger,
  entry: MemoryEntry,
): Promise<void> {
  try {
    await memory.save(entry);
  } catch (err) {
    logger.warn('memory.save falló — el turno continúa', { err, id: entry.id });
  }
}

/**
 * Recupera el contexto del LLM combinando `getRecent` (cronológico) y
 * `searchSemantic` (semántico, opcional). Cada lectura tiene su propio
 * timeout (`timeoutMs`): una lenta resuelve a `[]` sin tumbar a la otra,
 * así un `searchSemantic` frío no nos deja sin el `getRecent` barato.
 *
 * El texto de memoria queda vacío si ambas lecturas aportan 0 entradas.
 * Devuelve también las entradas recientes tal como llegaron: un turno propio
 * saca de ahí lo último que Shiro dijo por su cuenta sin leer la memoria dos
 * veces.
 * El último mensaje del dueño solo se recupera de los recientes.
 *
 * `currentEntryId` es el mensaje que se está contestando: no entra en su
 * propio contexto, ni como reciente ni como parecido (era el primer resultado
 * de su propia búsqueda cuando ya había llegado a Letta).
 *
 * Un turno propio no contesta a ningún mensaje: va sin `query` (no hay
 * búsqueda por parecido, solo lo reciente) y sin `currentEntryId` (no se
 * excluye nada).
 */
export async function fetchContext(
  memory: TurnMemory,
  query: string | undefined,
  userId: string,
  currentEntryId: string | undefined,
  config: MemoryReadsConfig,
  logger: Logger,
): Promise<{
  memoryContext: string;
  recent: MemoryEntry[];
  lastOwnerMessageAt?: Date;
  /** `true` si en el contexto de un turno privado entró algo del almacén público. */
  hasPublic: boolean;
}> {
  // getRecent (cronológico, barato) y searchSemantic (requiere embeber la
  // query — puede ser lento por cold-start de embeddings) corren en paralelo
  // con timeout INDIVIDUAL: así un searchSemantic lento no arrastra al
  // getRecent. Cada lectura aporta lo que pueda dentro del deadline; si tarda
  // o falla, contribuye [] sin tumbar a la otra.
  const recentPromise: Promise<MemoryEntry[]> =
    config.recentLimit > 0
      ? withDeadline(
          memory.getRecent(
            userId,
            config.recentLimit,
            currentEntryId !== undefined ? { excludeId: currentEntryId } : undefined,
          ),
          config.timeoutMs,
          () => logger.warn(`memory.getRecent superó ${String(config.timeoutMs)}ms — sin recent`),
        )
      : Promise.resolve([]);

  const semanticPromise: Promise<MemoryEntry[]> =
    query !== undefined && config.semanticLimit > 0 && typeof memory.searchSemantic === 'function'
      ? withDeadline(
          // Uno de más: si el propio mensaje sale entre los parecidos, se
          // quita abajo y no se pierde su hueco.
          memory.searchSemantic(query, userId, config.semanticLimit + 1),
          config.timeoutMs,
          () =>
            logger.warn(
              `memory.searchSemantic superó ${String(config.timeoutMs)}ms — sin semantic`,
            ),
        )
      : Promise.resolve([]);

  const [recent, similar] = await Promise.all([recentPromise, semanticPromise]);
  // Lo que un turno privado lee del almacén público va aparte: rotulado y con
  // su propio límite (ADR 0037 §6). En un turno público todo es público y
  // nada lleva rótulo.
  const fromPublic = (entry: MemoryEntry): boolean =>
    entry.scope === 'public' && memory.scope !== 'public';
  // De los parecidos se quitan el propio mensaje y los que ya están entre lo
  // reciente: repetirlos gasta un hueco sin aportar nada.
  const recentIds = new Set(recent.map((entry) => entry.id));
  const fresh = similar.filter((entry) => entry.id !== currentEntryId && !recentIds.has(entry.id));
  const semantic = [
    ...fresh.filter((entry) => !fromPublic(entry)).slice(0, config.semanticLimit),
    ...fresh.filter(fromPublic).slice(0, memory.publicSemanticLimit ?? 0),
  ];
  if (recent.length === 0 && semantic.length === 0) {
    return { memoryContext: '', recent, hasPublic: false };
  }
  logger.info(
    `contexto recuperado: ${String(recent.length)} recientes + ${String(semantic.length)} semánticos`,
  );
  // En un turno privado cuentan también los mensajes del almacén público: son
  // del dueño, porque hasta P-33 no entra texto de terceros en ningún almacén
  // (ADR 0037 §6). Cuando D-0 deje entrar el chat, esto tiene que distinguirlos.
  const lastOwnerMessage = recent.filter((entry) => entry.role === 'user').at(-1);
  return {
    memoryContext: formatContext(recent, semantic, fromPublic),
    recent,
    lastOwnerMessageAt:
      lastOwnerMessage === undefined ? undefined : new Date(lastOwnerMessage.timestamp),
    hasPublic: recent.some(fromPublic) || semantic.some(fromPublic),
  };
}

/**
 * Resuelve `p`, o `[]` si tarda más de `ms` o si rechaza. Nunca lanza — una
 * lectura lenta/fallida contribuye vacío sin bloquear a la otra. El timer se
 * limpia siempre (sin fugas en un server long-running).
 */
function withDeadline(
  p: Promise<MemoryEntry[]>,
  ms: number,
  onTimeout: () => void,
): Promise<MemoryEntry[]> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      onTimeout();
      resolve([]);
    }, ms);
    const finish = (value: MemoryEntry[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    p.then(finish, () => {
      finish([]);
    });
  });
}

/**
 * Etiqueta legible de quién dijo una entrada, para el contexto del LLM. Lo que
 * Shiro dijo por su cuenta lleva su marca (ADR 0036 §7), venga de lo reciente
 * o de la búsqueda por parecido: Letta la guarda como etiqueta.
 */
/** Rótulo de lo que un turno privado lee del almacén público (ADR 0037 §6). */
const PUBLIC_MARK = ' (en público)';
const PUBLIC_NOTE = 'Lo marcado «en público» se dijo con gente delante, por ejemplo en un directo.';

function roleLabel(entry: MemoryEntry): string {
  if (entry.role === 'user') return 'Usuario';
  if (entry.role === 'tool') return 'Acción de Shiro';
  if (isReminderEntry(entry)) return 'Shiro (un recordatorio que pidió el usuario)';
  return isOwnTurnEntry(entry) ? 'Shiro (por su cuenta)' : 'Shiro';
}

function formatContext(
  recent: readonly MemoryEntry[],
  semantic: readonly MemoryEntry[],
  fromPublic: (entry: MemoryEntry) => boolean,
): string {
  const lines: string[] = [];
  const line = (entry: MemoryEntry): string =>
    `- ${roleLabel(entry)}${fromPublic(entry) ? PUBLIC_MARK : ''}: ${entry.text}`;

  if (recent.length > 0) {
    lines.push('Conversación reciente:');
    for (const entry of recent) lines.push(line(entry));
  }

  if (semantic.length > 0) {
    if (lines.length > 0) lines.push('');
    lines.push('Otros momentos relevantes de la conversación:');
    for (const entry of semantic) lines.push(line(entry));
  }

  if (recent.some(fromPublic) || semantic.some(fromPublic)) lines.push('', PUBLIC_NOTE);

  return lines.join('\n');
}

/**
 * Sintetiza el texto con el módulo TTS, cachea el buffer y emite
 * `tts:audio` con la **ruta** del audio (`/audio/<id>.<ext>`), sin servidor
 * ni puerto: el core-host no sabe con qué dirección llega cada cliente hasta
 * él, así que cada uno la resuelve contra el origen de su conexión al bus
 * (enmienda del 2026-11-19 del ADR 0020). El cliente la pide y emitirá
 * `tts:audio-ended` cuando termine la reproducción. Si la cadena de TTS falla
 * por completo, o si el `audioCache` no está configurado
 * (tests legacy), cae al simulador que emite `tts:audio-ended` con un
 * delay proporcional al texto — así el resto del estado del cliente
 * (Orbe que vuelve a idle, subtítulos) se desbloquea aunque no haya audio.
 *
 * `turnId` es el turno del que es la voz. `onAudio` recibe el `audioId`
 * justo antes de emitirlo, para quien quiera seguirle la pista (la latencia
 * hasta el primer audio).
 *
 * `mute` calla la voz (ADR 0036 §1 y §2): si se dispara antes de emitirla, no
 * hay `tts:audio` y sale `tts:audio-ended`, igual que cuando falla la cadena.
 * Devuelve `true` si la calló.
 *
 * Exportado para que los avisos del sistema (`system-notice.ts`) usen la
 * misma cadena TTS que los turnos del dueño.
 */
export async function dispatchTTS(
  bus: IEventBus<EventMap>,
  tts: ITTSModule,
  audioCache: AudioCache | undefined,
  text: string,
  emotion: EventMap['llm:responded']['emotion'],
  userId: string,
  turnId: string,
  simulationSpeed: number,
  logger: Logger,
  onAudio?: (audioId: string) => void,
  mute?: AbortSignal,
): Promise<boolean> {
  /** Nadie va a oír esta voz: no sale, y el cliente deja de esperarla. */
  const silenced = (): boolean => {
    if (mute?.aborted !== true) return false;
    void bus.emit('tts:audio-ended', { userId });
    return true;
  };
  if (silenced()) return true;
  if (audioCache === undefined) {
    // Camino legacy: simula `tts:audio-ended` tras un delay. Permite
    // que tests existentes que no inyectan audioCache sigan funcionando.
    simulateTTSEnd(bus, text, userId, simulationSpeed);
    return false;
  }
  try {
    // Callada mientras se sintetizaba, no espera a esa voz: una síntesis que
    // se quede colgada no puede retener al turno, ni a la cola detrás.
    // La señal viaja también a quien sintetiza, para que deje de hacerlo.
    const synthesized = await untilAborted(tts.synthesize({ text, emotion, signal: mute }), mute);
    if (silenced() || synthesized === undefined) return true;
    const { audio, mimeType } = synthesized;
    const { audioId, relativeUrl } = audioCache.put(audio, mimeType);
    try {
      onAudio?.(audioId);
    } catch (err) {
      // Quien sigue el audio no puede dejar al turno sin voz.
      logger.warn('onAudio falló — el audio se emite igualmente', { err });
    }
    await bus.emit('tts:audio', {
      url: relativeUrl,
      audioId,
      mimeType,
      userId,
      turnId,
    });
  } catch (err) {
    // Toda la cadena TTS falló. El cliente nunca recibe `tts:audio` ni
    // tendrá audio para este turno — emitimos `tts:audio-ended` directo
    // para desbloquear el estado `speaking` en el reducer. El texto sí
    // se mostró ya por `llm:responded`, así que el usuario lee la
    // respuesta aunque no la escuche.
    logger.warn('TTS falló entero — emitiendo tts:audio-ended directo', { err });
    void bus.emit('tts:audio-ended', { userId });
    // Falló con la voz ya callada: cuenta como callada.
    return mute?.aborted === true;
  }
  return false;
}

/**
 * Espera a `work` hasta que `signal` se dispare. Si la señal llega antes,
 * devuelve `undefined`, y lo que `work` acabe dando, o su fallo, se ignora.
 */
async function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | undefined> {
  if (signal === undefined) return work;
  let stopWaiting = (): void => undefined;
  const aborted = new Promise<undefined>((resolve) => {
    const onAbort = (): void => {
      resolve(undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    stopWaiting = () => {
      signal.removeEventListener('abort', onAbort);
    };
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    stopWaiting();
    // Si ganó la señal, `work` sigue por su cuenta: que su fallo no quede
    // sin atender.
    void work.catch(() => undefined);
  }
}

/**
 * Emite `tts:audio-ended` tras un delay proporcional al largo del texto.
 * Solo se usa en tests legacy sin `audioCache` configurado — en
 * producción siempre hay audioCache y el cliente emite `tts:audio-ended`
 * cuando termina la reproducción real.
 */
function simulateTTSEnd(
  bus: IEventBus<EventMap>,
  text: string,
  userId: string,
  speed: number,
): void {
  const baseMs = Math.max(MIN_SIMULATED_TTS_MS, text.length * MS_PER_CHARACTER);
  const delay = baseMs * speed;
  setTimeout(() => {
    void bus.emit('tts:audio-ended', { userId });
  }, delay);
}
