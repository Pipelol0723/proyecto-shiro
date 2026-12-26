/**
 * Bootstrap del core-host — pega las piezas para arrancar el Orchestrator
 * server-side. Reutilizable desde `server.ts` (producción) y desde tests
 * de integración.
 *
 * Flujo:
 *   1. Logger raíz.
 *   2. WebSocketServerTransport: reserva `port` enseguida, pero no
 *      atiende a nadie hasta el último paso (P-13).
 *   3. EventBus inyectando el transport.
 *   4. ModuleLoader con factories registradas (mocks por ahora — ver
 *      `mocks/noop-modules.ts`).
 *   5. Orchestrator.init() instancia los 7 módulos.
 *   6. `wireMockConversationFlow` engancha la simulación al bus para que
 *      `user:message` produzca el ciclo completo. Se reemplazará por el
 *      pipeline real en PR 7.
 *   7. `buildSystemPrompt(character)` produce el string que el wiring de
 *      PR 7 inyectará como `systemPrompt` en cada `LLMRequest`.
 *
 * El `config` y el `character` se reciben ya parseados (responsabilidad
 * del caller: `server.ts` lee del disco; los tests pasan fixtures).
 *
 * Ver ADR 0012 (split cliente/server) y ADR 0001 (modular event-driven).
 */

import path from 'node:path';
import {
  AnthropicLLM,
  buildSystemPrompt,
  ElevenLabsTTS,
  EventBus,
  GeminiTTS,
  HIYORI_EXPRESSION_ALIASES,
  HybridRouter,
  type IPublicChannel,
  Live2DAvatar,
  Logger,
  ModuleLoader,
  OllamaLLM,
  Orchestrator,
  ToolsRegistry,
  WhisperSTT,
  type Character,
  type EventMap,
  type GeminiVoiceStatus,
  type IEventBus,
  type ITTSModule,
  type MemoryScope,
  type ModulesConfig,
} from '@proyecto-shiro/core';
import {
  assertSeparateStores,
  InitiativeStore,
  MemoryManager,
  parseInitiativeConfig,
  parseNotesConfig,
  parseLiveConfig,
  parseNoticesConfig,
  parsePublicMemoryConfig,
  PresenceStore,
  publicMemoryManagerConfig,
  registerFsTools,
  registerReminderTools,
  registerShellTool,
  ReminderStore,
  SystemTTS,
  UsageLedger,
} from '@proyecto-shiro/core/node';
import { WebSocketServerTransport } from './transports/websocket-server-transport.js';
import { wireConversationFlow } from './pipeline/conversation-flow.js';
import { createSystemNotice } from './pipeline/system-notice.js';
import { wireVoiceRepeat } from './pipeline/voice-repeat.js';
import { createTurnQueue } from './pipeline/turn-queue.js';
import { toSnapshotEntries } from './pipeline/memory-snapshot.js';
import { createApprovalGate } from './pipeline/approval-gate.js';
import { wireSelfDev } from './selfdev/wire-selfdev.js';
import { buildSelfDevAnnounceTurn, buildSelfDevToolTurn } from './selfdev/selfdev-memory.js';
import type { SelfDevOutcome } from './selfdev/selfdev-session.js';
import { AudioCache } from './audio/audio-cache.js';
import { createAudioRouteHandler } from './audio/audio-route.js';
import { buildTtsChain } from './tts/build-tts-chain.js';
import { FileTtsUsageCounter } from './tts/tts-usage-counter.js';
import { checkGeminiVoice, resolveGeminiVoiceTarget } from './health/gemini-voice-check.js';
import { logBackupNotice, readLastBackup } from './health/last-backup.js';
import { checkSystemHealth, resolveHealthTargets } from './health/system-health.js';
import { watchCloudKey, type CloudKeyIssue } from './health/cloud-key-watch.js';
import { wireMemoryClear } from './memory/clear-requests.js';
import {
  createPrivateMemoryView,
  createPublicMemoryView,
  type MemoryView,
} from './memory/memory-views.js';
import { wireNotes } from './notes/wire-notes.js';
import { createReviewRunner, type ReviewRunner } from './notes/review-runner.js';
import { createNoteRaiser } from './notes/note-raiser.js';
import { createNoticeRouter } from './notices/notice-router.js';
import { createActivityMode } from './presence/activity-mode.js';
import { createPresenceTracker, type PresenceTracker } from './presence/presence-tracker.js';
import { createVoiceActivity } from './presence/voice-activity.js';
import { createUsageMeter, type UsageMeter } from './usage/usage-meter.js';
import { createJudge } from './initiative/judge.js';
import { createOwnTurn, type OwnTurn } from './initiative/own-turn.js';
import { createReminderRunner, type ReminderRunner } from './initiative/reminder-runner.js';
import { createReminderTurn } from './initiative/reminder-turn.js';
import { createSpontaneous } from './initiative/spontaneous.js';
import { createTriggers, type Triggers } from './initiative/triggers.js';
import { wireInitiative } from './initiative/wire-initiative.js';
import { computerSignals } from './senses/computer-signals.js';
import { discordSignals } from './senses/discord-signals.js';
import { createPublicSenseLines, createSenseLines } from './senses/sense-context.js';
import { createTwitchAuth } from './live/twitch-auth.js';
import { createTwitchChannel } from './live/twitch-channel.js';
import { wireLive } from './live/wire-live.js';
import { createSenseHub, type SenseHub } from './senses/sense-hub.js';
import { buildSenses, type BuildSensesOptions } from './senses/sense-registry.js';
import { wireSenses } from './senses/wire-senses.js';
import { saveSecretsEnv, SECRET_FIELD_TO_ENV, type ManagedKey } from './secrets/secrets-file.js';

// Cada cuánto se mira si toca un disparo: el saludo tarda como mucho esto en salir.
const TRIGGER_TICK_MS = 5_000;

export interface BootstrapOptions {
  /** Puerto WS. `0` para que el SO asigne uno (útil en tests). */
  port: number;
  /** Host en el que escuchar. Default `127.0.0.1`. Ver ADR 0027, 2a. */
  host?: string;
  /** Path del endpoint WS. Default `/bus`. */
  path?: string;
  /** Config validada (ya pasada por `ConfigLoader.loadModulesConfig`). */
  config: ModulesConfig;
  /**
   * Personaje activo. Ya parseado por `CharacterLoader.loadFromFile`.
   * El caller (server.ts) hace el I/O; tests pasan un fixture inline.
   */
  character: Character;
  /** Logger ya construido. Si se omite, se crea uno con LOG_LEVEL del entorno. */
  logger?: Logger;
  /** Acelera/relentece el simulador. Default 1 (humano). 0 = inmediato. */
  simulationSpeed?: number;
  /**
   * Solo para tests. Se llama con las fábricas reales ya registradas y antes
   * de instanciar ningún módulo: registrar otra con el mismo nombre la
   * sustituye. Así un test cambia los modelos por dobles sin tocar la config.
   *
   * Vale para los dos LLM y el router. La memoria tiene que seguir siendo un
   * `MemoryManager` (el arranque usa su ciclo de vida), y con un doble de STT
   * el aviso de que Whisper no responde no se emite.
   */
  registerModules?: (loader: ModuleLoader) => void;
  /**
   * Deja cargando el modelo local al arrancar, sin esperarlo, para que el
   * primer mensaje no pague el arranque en frío. Lo pide el servidor de
   * verdad. Por defecto no, para que un test no cargue un modelo en el
   * equipo de quien lo ejecuta.
   */
  warmUpLocalModel?: boolean;
  /**
   * Solo para tests: con qué lee del sistema el sentido del equipo. Sin esto,
   * el lector de Windows.
   */
  senses?: BuildSensesOptions;
  /**
   * Solo para tests: el canal del chat de los directos. Sin esto, el de
   * Twitch si está encendido en la configuración.
   */
  liveChannel?: (onChange: () => void) => IPublicChannel;
}

export interface BootstrapResult {
  bus: IEventBus<EventMap>;
  orchestrator: Orchestrator;
  transport: WebSocketServerTransport;
  presence: PresenceTracker;
  logger: Logger;
  /** Personaje cargado. Inmutable durante el lifetime del server. */
  character: Character;
  /** System prompt pre-construido — se reutiliza turn a turn sin recomputar. */
  systemPrompt: string;
  /** Intenta abrir un turno propio por un disparo (ADR 0036 §7). */
  ownTurn: OwnTurn;
  /** Para las pruebas y las demos: permite dar un tic sin esperar al temporizador. */
  triggers: Triggers;
  /** Para pruebas y demos: permite dar un tic. Falta si no se pudo abrir la tabla. */
  reminders?: ReminderRunner;
  /** Para pruebas y demos: permite dar un tic. Falta con `notes.reviewer: none`. */
  review?: ReviewRunner;
  /** El almacén público de la memoria (ADR 0037 §6). Para pruebas y demos. */
  publicMemory: MemoryManager;
  /** Lo último que se sabe de cada sentido encendido (ADR 0038). Para pruebas y demos. */
  senses: SenseHub;
  /** Cierra todo limpiamente — útil para tests y para SIGINT en server. */
  shutdown: () => Promise<void>;
}

/**
 * Construye e inicializa el core-host. Devuelve handles para que el
 * llamador pueda inspeccionar / apagar.
 *
 * Llama a esto desde `server.ts` (entry point real) o desde tests. La
 * `Promise` resuelve cuando el server está escuchando y el Orchestrator
 * ha emitido `bus:ready`.
 *
 * El puerto se reserva al principio y se empieza a atender al final, con
 * todos los manejadores ya puestos (P-13). Antes se atendía desde el primer
 * momento, y un cliente que conectaba durante el arranque se quedaba sin
 * historial, sin el estado de los servicios y perdía sus primeros mensajes.
 * Reservarlo al principio importa: si ya hay otro core-host en ese puerto,
 * este falla enseguida, sin haber abierto la memoria ni llamado a nadie.
 * Tampoco se espera a Letta para empezar a atender.
 */
export async function bootstrap(options: BootstrapOptions): Promise<BootstrapResult> {
  // Lo primero, antes de reservar el puerto o abrir nada: con el bloque
  // `initiative:` mal escrito el servidor no arranca. Una errata ahí podría
  // dejar encendido algo que el dueño apagó (ADR 0036 §8).
  const initiativeSettings = parseInitiativeConfig(options.config.initiative);
  const notesSettings = parseNotesConfig(options.config.notes);
  // Igual con el bloque `public` de la memoria: una errata en sus modos
  // dejaría como privado un directo (ADR 0037 §6).
  const rawMemoryConfig = options.config.modules.memory.config;
  const publicSettings = parsePublicMemoryConfig(rawMemoryConfig);
  // Y con el bloque `senses:`: una errata dejaría encendido un sentido que el
  // dueño quiso apagar (ADR 0038 §9). Crearlos no carga ni lee nada todavía.
  const senseEntries = buildSenses(options.config.senses, options.senses);
  // Y con el bloque `notices:`: una errata dejaría saliendo en una
  // notificación lo que el dueño quiso callar (ADR 0036, nota de SE-2).
  const noticesSettings = parseNoticesConfig(options.config.notices);
  // Y con el bloque `live:`: una errata dejaría conectado al chat a quien el
  // dueño quiso dejar fuera (ADR 0039 §11).
  const liveSettings = parseLiveConfig(options.config.live);
  const logger = options.logger ?? new Logger();
  const child = logger.child({ module: 'bootstrap' });
  // Quien guarda lo último que dijo cada sentido. No pregunta hasta el final
  // del arranque. Las reglas, la presencia y el contexto le preguntan a él y
  // no al bus: un evento de un cliente no cambia un dato (ADR 0038 §5).
  const senseHub = createSenseHub({ senses: senseEntries, logger });
  const computer = computerSignals(senseHub);
  const discord = discordSignals(senseHub);

  // 1. Transport server-side. Reserva el puerto ya (si está ocupado, falla
  //    aquí, antes de tocar nada) pero todavía no atiende: quien conecte
  //    recibe un 503 y reintenta hasta que todo esté en su sitio.
  const transport = new WebSocketServerTransport({
    port: options.port,
    host: options.host,
    path: options.path,
    logger,
    deferConnections: true,
  });
  await transport.ready();

  // 2. EventBus inyectando el transport.
  const bus = new EventBus<EventMap>({
    logger,
    transports: [transport],
  });
  const presence = createPresenceTracker({
    bus,
    clientCount: () => transport.clientCount,
    // Con el sentido del equipo encendido, llevar un rato sin tocarlo es no
    // estar delante, aunque la ventana de la app esté a la vista. En una
    // llamada de Discord no: se habla sin tocar el equipo.
    away: () => computer.away() && !discord.inCall(),
    logger: logger.child({ module: 'presence' }),
  });
  transport.onConnection(() => presence.clientConnected());

  // 3. ModuleLoader con factories. LLM local/cloud y Router son ya las
  //    implementaciones reales (PRs 5, 6, 7). STT/TTS/Memory/Avatar
  //    siguen siendo mocks no-op hasta sus respectivos hitos.
  const loader = new ModuleLoader({ logger });
  loader.register('OllamaLLM', (cfg, deps) => new OllamaLLM(cfg, deps));
  loader.register('AnthropicLLM', (cfg, deps) => new AnthropicLLM(cfg, deps));
  loader.register('HybridRouter', (cfg, deps) => new HybridRouter(cfg, deps));
  loader.register('WhisperSTT', (cfg, deps) => new WhisperSTT(cfg, deps));
  // ElevenLabsTTS necesita el mapeo de emociones del character para
  // traducir `emotion → stability` por turno. Lo pasamos via closure
  // sobre `options.character.emotions` — mantiene el contrato del
  // factory `(cfg, deps)` y el cast explícito al character vive aquí.
  loader.register(
    'ElevenLabsTTS',
    (cfg, deps) => new ElevenLabsTTS(cfg, deps, { emotions: options.character.emotions }),
  );
  // GeminiTTS (ADR 0034 §4): el contador mensual de segundos se guarda en
  // `data/tts-usage.json` (cwd del proceso, ya ignorado por git).
  loader.register(
    'GeminiTTS',
    (cfg, deps) =>
      new GeminiTTS(cfg, deps, {
        emotions: options.character.emotions,
        usage: new FileTtsUsageCounter({
          dir: path.resolve(process.cwd(), 'data'),
          logger: deps.logger,
        }),
      }),
  );
  // SystemTTS lo instancia `buildTtsChain` al final de la cadena, con
  // `tts.providers.SystemTTS` o `{}` si no hay entrada. Ver ADR 0020 y 0034.
  loader.register('SystemTTS', (cfg, deps) => new SystemTTS(cfg, deps));
  loader.register('MemoryManager', (cfg, deps) => new MemoryManager(cfg, deps));
  // Live2DAvatar es lógico server-side (no carga PIXI). Recibe las
  // emociones del character YAML para resolver `emotion → expressionName`
  // y los aliases de Hiyori mientras es el modelo placeholder. Ver
  // ADR 0021. Cuando llegue el modelo definitivo con nombres alineados
  // al YAML, este alias desaparece.
  loader.register(
    'Live2DAvatar',
    (cfg, deps) =>
      new Live2DAvatar(cfg, deps, {
        emotions: options.character.emotions,
        expressionAliases: HIYORI_EXPRESSION_ALIASES,
      }),
  );
  // Tools agénticas (ADR 0022). PR #1: el registry arranca vacío. Las
  // tools FS/shell (Node-only) se registrarán en él en PRs siguientes.
  loader.register('ToolsRegistry', (cfg, deps) => new ToolsRegistry(cfg, deps));
  options.registerModules?.(loader);

  // 4. Orchestrator: instancia los 7 módulos y emite `bus:ready`.
  const orchestrator = new Orchestrator({ bus, loader, logger, config: options.config });
  await orchestrator.init();

  // Tools FS (ADR 0022 §3): el slot `tools` se cargó vacío; aquí le
  // registramos las tools Node-only con su scope desde `tools.config.fs`.
  // Las `confirm` (write/delete) quedan dormidas hasta el loop tool-use
  // (PR #4) + el modal de aprobación (PR #5) — nada las invoca aún.
  registerFsTools(orchestrator.getModules().tools, options.config.modules.tools.config?.fs, {
    logger,
    bus,
  });
  // Tool shell:exec (ADR 0022 §3): allowlist de comandos desde
  // `tools.config.shell`. Tier `confirm` — dormida hasta el loop tool-use
  // (PR #4) + el modal de aprobación (PR #5).
  registerShellTool(orchestrator.getModules().tools, options.config.modules.tools.config?.shell, {
    logger,
    bus,
  });

  // 4b. MemoryManager necesita lifecycle propio (drainer en background +
  //     SQLite). El factory devuelve IMemoryModule pero sabemos por el
  //     YAML que es un MemoryManager. Cast justificado: el bootstrap es
  //     quien controla el wiring; si en el futuro se permite swappear
  //     el slot memory por algo sin start/stop, este cast hay que revisarlo.
  const memoryManager = orchestrator.getModules().memory as MemoryManager;
  // 4b bis. El almacén público (ADR 0037 §6): otro gestor igual, con su
  //     archivo y su agente de Letta. Si no se puede abrir, o comparte archivo
  //     o agente con el privado, el servidor no arranca: mejor eso que un
  //     directo que lee o guarda en la memoria privada.
  let publicMemory: MemoryManager;
  try {
    publicMemory = loader.load<MemoryManager>(
      'MemoryManager',
      publicMemoryManagerConfig(rawMemoryConfig, publicSettings, memoryManager.getLocalDbPath()),
      { logger: logger.child({ store: 'public' }), bus },
    );
    try {
      assertSeparateStores(
        { dbPath: memoryManager.getLocalDbPath(), agentId: memoryManager.getAgentId() },
        { dbPath: publicMemory.getLocalDbPath(), agentId: publicMemory.getAgentId() },
      );
    } catch (err) {
      await publicMemory.stop();
      throw err;
    }
  } catch (err) {
    // Lo ya abierto se cierra: el puerto queda libre para el siguiente intento.
    await memoryManager.stop();
    await orchestrator.shutdown();
    await transport.close();
    throw err;
  }
  // No se espera: su primer paso es un ping a Letta, que puede tardar decenas
  // de segundos si no contesta. Lo reciente sale de SQLite y los turnos se
  // guardan igual; el drenado hacia Letta empieza cuando el ping termine.
  void memoryManager.start().catch((err: unknown) => {
    child.warn('la memoria no pudo arrancar su sincronización con Letta', { err });
  });
  void publicMemory.start().catch((err: unknown) => {
    child.warn('la memoria pública no pudo arrancar su sincronización con Letta', { err });
  });

  // 4b'. WhisperSTT: healthcheck no bloqueante. Si el microservicio Python
  //      no responde (no arrancado, otro puerto, modelo aún cargando), el
  //      core-host sigue funcionando — STT solo afecta al input por voz.
  //      Si está activo el módulo real (no un mock), pingamos en background.
  const sttModule = orchestrator.getModules().stt;
  if (sttModule instanceof WhisperSTT) {
    const whisperStt = sttModule;
    void (async (): Promise<void> => {
      const ok = await whisperStt.ping();
      if (ok) {
        child.info(`WhisperSTT: microservicio reachable en ${whisperStt.serviceUrl}`);
      } else {
        child.warn(
          `WhisperSTT: microservicio NO responde en ${whisperStt.serviceUrl} — el chat por voz no estará disponible. ` +
            `Levanta el contenedor con: docker compose up -d whisper`,
        );
      }
    })();
  }

  const memoryReads = memoryManager.getPipelineConfig();
  const userId = options.config.modules.memory.config?.user_id;
  const snapshotUserId = typeof userId === 'string' && userId.length > 0 ? userId : 'default';

  // 4c. Snapshot del historial al conectar — cuando un cliente nuevo entra,
  //     pedimos los últimos N turnos a la memoria (salen de SQLite, así que
  //     también con Letta apagado) y los empujamos vía `memory:snapshot`.
  //     La memoria no separa por usuario: lo que el cliente dijo como «me»
  //     entra aunque aquí se pida con el `user_id` de la config.
  //     El cliente decide aplicarlos solo si su historial está vacío
  //     (idempotencia en el reducer). Ver ADR 0017 sección "Sync con cliente".
  //     Con dos almacenes (ADR 0037 §6) sale de la vista del ámbito vigente:
  //     con un modo público puesto, solo del almacén público. Se manda también
  //     al cambiar de ámbito, y entonces aunque esté vacío: la app tiene que
  //     quitar de la vista lo que enseñaba.
  const privateView = createPrivateMemoryView({
    privateStore: memoryManager,
    publicStore: publicMemory,
    publicSemanticLimit: publicSettings.semantic_limit,
    // Menos de lo que espera el turno: una búsqueda pública lenta no lo deja
    // también sin los recuerdos privados.
    publicTimeoutMs: Math.floor(memoryReads.timeoutMs * 0.8),
    logger,
  });
  const publicView = createPublicMemoryView({ publicStore: publicMemory });
  const memoryFor = (scope: MemoryScope): MemoryView =>
    scope === 'public' ? publicView : privateView;
  const sendSnapshot = async (scope: MemoryScope, evenIfEmpty: boolean): Promise<void> => {
    try {
      const entries = await memoryFor(scope).getRecent(snapshotUserId, memoryReads.snapshotLimit);
      // El ámbito cambió mientras se leía: lo manda quien atiende el cambio.
      if (activity.scope() !== scope) return;
      if (entries.length === 0 && !evenIfEmpty) return; // sin historial, nada que hidratar
      await bus.emit('memory:snapshot', {
        entries: toSnapshotEntries(entries),
        scope,
        // Se leen al mandarlo: el `turn:ended` de cada uno sale después.
        pendingTurnIds: turns.pendingOwnerTurns(),
        userId: snapshotUserId,
      });
    } catch (err) {
      child.warn('memory:snapshot falló', { err });
    }
  };

  const memoryDbPath = memoryManager.getLocalDbPath();
  // 4c ter. Recordatorios y temporizadores (ADR 0036 §6): su tabla, en el
  //     SQLite de la memoria, y las tres herramientas con las que el modelo
  //     los crea, los lista y los cancela. Sin poder abrir la tabla, este
  //     arranque va sin ellos: ni herramientas ni avisos.
  let reminderStore: ReminderStore | undefined;
  try {
    reminderStore = new ReminderStore({ dbPath: memoryDbPath, logger });
    registerReminderTools(orchestrator.getModules().tools, reminderStore, { logger });
  } catch (err) {
    reminderStore?.close();
    reminderStore = undefined;
    child.warn('no hay recordatorios: no se pudo abrir su tabla o registrar sus herramientas', {
      err,
    });
  }

  // 4c quater. El modo de actividad del dueño (ADR 0037 §6): juego o directo.
  //     Decide el ámbito de los turnos que se aceptan y se guarda junto a la
  //     memoria local, para que un reinicio en mitad de un directo no lo
  //     vuelva privado. Si no se puede leer, este arranque empieza en público.
  let presenceStore: PresenceStore | undefined;
  try {
    presenceStore = new PresenceStore({ dbPath: memoryDbPath });
  } catch (err) {
    child.warn('no se pudo abrir dónde se guarda el modo de actividad', { err });
  }
  const activity = createActivityMode({
    bus,
    publicModes: publicSettings.modes,
    ...(presenceStore !== undefined ? { store: presenceStore } : {}),
    // La cola y los apuntes se montan más abajo: aquí solo se los nombra, y
    // nadie llama a esto antes de que el servidor empiece a atender.
    cancelPrivateTurns: () => {
      // Lo que saben los sentidos se deja de enseñar ya, sin esperar al corte:
      // puede tardar, y un directo puede estar emitiendo la pantalla.
      void senses.announce();
      return turns.cancelScope('private');
    },
    onScopeChanged: (scope) => {
      void sendSnapshot(scope, true);
      void notes.announce();
      // Al quitar el modo público vuelven los datos de los sentidos. Al
      // ponerlo ya se anunciaron arriba sin ellos; repetirlo no cambia nada.
      void senses.announce();
      // El canal del chat solo está conectado con un modo público (ADR 0039 §1).
      live.sync();
    },
    userId: snapshotUserId,
    logger,
  });
  const publicMode = (): boolean => activity.scope() === 'public';
  transport.onConnection(() => {
    void activity.announce();
    // En público se manda aunque esté vacío: la app no se queda con lo privado.
    void sendSnapshot(activity.scope(), publicMode());
  });

  // 4c bis. Borrar memoria a petición del dueño (P-11b): recuento y, con su
  //     ficha, borrado. Llega a los dos almacenes y, con un modo público
  //     puesto, no se vacía nada (ADR 0037 §9). Ver `memory/clear-requests.ts`.
  let review: ReviewRunner | undefined;
  const disposeMemoryClear = wireMemoryClear({
    bus,
    memory: memoryManager,
    publicMemory,
    publicMode,
    beforeClear: () => review?.stop() ?? Promise.resolve(),
    ...(reminderStore !== undefined ? { reminders: reminderStore } : {}),
    logger: child,
    userId: snapshotUserId,
  });
  const notes = wireNotes({
    bus,
    notes: memoryManager.notes,
    // Con un modo público puesto la app no enseña los apuntes: son privados.
    hidden: publicMode,
    userId: snapshotUserId,
    logger,
  });
  transport.onConnection(() => {
    void notes.announce();
  });

  // 4c ter. Los sentidos (ADR 0038 §5 y §10): las líneas que dan al contexto
  //     de un turno privado y el anuncio de su estado a la app. Con un modo
  //     público puesto no dan ninguna línea y el anuncio va sin datos, salvo
  //     los de un sentido público (ADR 0039 §2): un turno público pide sus
  //     líneas aparte.
  const senseLines = createSenseLines({ hub: senseHub, hidden: publicMode, logger });
  const publicSenseLines = createPublicSenseLines({ hub: senseHub, logger });
  const senses = wireSenses({
    bus,
    hub: senseHub,
    hidden: publicMode,
    userId: snapshotUserId,
    logger,
  });
  transport.onConnection(() => {
    void senses.announce();
  });

  // 4c quater. Los directos (ADR 0039, paso D-1): el canal del chat, que solo
  //     se conecta con un modo público puesto, y `live:changed` para la app.
  //     Crear el canal no conecta con nadie. Los permisos de Twitch se leen
  //     de un archivo junto a `secrets.env`, que escribe el alta por terminal.
  const { twitch } = liveSettings;
  const live = wireLive({
    bus,
    enabled: liveSettings.enabled,
    createChannel:
      options.liveChannel ??
      (twitch.enabled
        ? (onChange) =>
            createTwitchChannel({
              channel: twitch.channel,
              auth: createTwitchAuth({ dir: process.cwd(), fetch, logger }),
              fetch,
              logger,
              onChange,
            })
        : undefined),
    publicMode,
    userId: snapshotUserId,
    logger,
  });
  transport.onConnection(() => {
    void live.announce();
  });

  // 4d. Healthcheck del sistema para la pantalla Sistema (ADR 0024 §6). El
  //     chequeo es server-side (acceso de red directo + conoce process.env),
  //     evitando CORS. Se emite al arrancar, al conectar un cliente nuevo,
  //     y en respuesta a `system:health-check`. Nunca expone el valor de
  //     las keys, solo su presencia.
  const healthTargets = resolveHealthTargets(options.config);
  // La última copia de seguridad se anota al lado de la memoria local. Al
  // arrancar se avisa si es vieja o no hay ninguna; el informe lleva la fecha.
  logBackupNotice(child, memoryDbPath, new Date());
  // Lo que se sabe de la clave de la nube por los turnos (ver más abajo).
  let cloudIssue: CloudKeyIssue | undefined;
  const checkAndEmitHealth = (): void => {
    void (async (): Promise<void> => {
      try {
        // Se relee en cada informe: la copia se hace con la app en marcha.
        const lastBackup = readLastBackup(memoryDbPath);
        const report = await checkSystemHealth({
          ...healthTargets,
          logger,
          ...(geminiVoice !== undefined && { geminiVoice }),
          ...(cloudIssue !== undefined && { cloudIssue }),
          ...(lastBackup !== undefined && { lastBackup }),
        });
        await bus.emit('system:health', report);
      } catch (err) {
        child.warn('system:health falló', { err });
      }
    })();
  };
  // Caducidad de la voz de Gemini (ADR 0034 §5): solo si GeminiTTS está en la
  // cadena. Se consulta UNA vez, en segundo plano (no retrasa el arranque), y
  // el resultado se cachea para el informe de salud; por eso el aviso por log
  // es solo al arrancar. Sin clave la consulta no hace ninguna petición. Al
  // terminar se re-emite el informe, para que un cliente que se conectó antes
  // reciba `geminiVoice` sin esperar a un nuevo health-check.
  let geminiVoice: GeminiVoiceStatus | undefined;
  const geminiTarget = resolveGeminiVoiceTarget(options.config.modules.tts);
  if (geminiTarget !== undefined) {
    void (async (): Promise<void> => {
      const result = await checkGeminiVoice({
        apiKey: process.env.GEMINI_API_KEY,
        voiceId: geminiTarget.voiceId,
        baseUrl: geminiTarget.baseUrl,
      });
      const voiceLabel = geminiTarget.voiceId ?? 'sin voice_id';
      geminiVoice = result;
      checkAndEmitHealth();
      if (result.status === 'expiring') {
        child.warn(
          `Voz de Gemini (${voiceLabel}): caduca en ${String(result.daysLeft)} días (${String(result.expiresAt)}). Diseña otra voz y actualiza voice_id (ADR 0034).`,
        );
      } else if (result.status === 'expired') {
        child.warn(
          `Voz de Gemini (${voiceLabel}): caducó el ${String(result.expiresAt)}. Diseña otra voz y actualiza voice_id (ADR 0034).`,
        );
      } else if (result.status === 'missing') {
        child.warn(
          `Voz de Gemini (${voiceLabel}): el voice_id configurado ya no existe. Diseña otra voz y actualiza voice_id (ADR 0034).`,
        );
      } else if (result.status === 'unknown') {
        child.info(`Voz de Gemini (${voiceLabel}): no se pudo comprobar su caducidad.`);
      }
    })();
  }
  const unsubscribeHealth = bus.on('system:health-check', () => {
    checkAndEmitHealth();
  });
  // Si un turno acaba con la nube rechazando la clave o sin cuota, el informe
  // lo dice y se vuelve a emitir en ese momento; igual cuando se arregla.
  const cloudKey = watchCloudKey(bus, (issue) => {
    cloudIssue = issue;
    checkAndEmitHealth();
  });
  transport.onConnection(() => {
    checkAndEmitHealth();
  });

  // 4d bis. Gasto mensual por origen (ADR 0036 §9), en el SQLite de la memoria.
  let usageLedger: UsageLedger | undefined;
  let usageMeter: UsageMeter | undefined;
  try {
    usageLedger = new UsageLedger({ dbPath: memoryDbPath, logger });
    usageMeter = createUsageMeter({
      bus,
      ledger: usageLedger,
      prices: options.config.usage.prices,
      capUsd: initiativeSettings.monthly_cap_usd,
      logger,
    });
  } catch (err) {
    child.warn('el gasto no se anota: no se pudo abrir el libro', { err });
  }
  transport.onConnection(() => {
    void usageMeter?.report();
  });

  // 4d-bis. El nivel de iniciativa (ADR 0036 §8): lo elegido en la app se
  //     guarda junto a la memoria local y manda sobre el YAML. Sin poder
  //     abrirlo, este arranque va con la iniciativa apagada.
  let initiativeStore: InitiativeStore | undefined;
  try {
    initiativeStore = new InitiativeStore({ dbPath: memoryDbPath, logger });
  } catch (err) {
    child.warn('no se pudo abrir lo que la iniciativa guarda junto a la memoria', { err });
  }
  const initiative = wireInitiative({
    bus,
    settings: initiativeSettings,
    ...(initiativeStore !== undefined ? { store: initiativeStore } : {}),
    capStatus: () => usageMeter?.capStatus() ?? 'unknown',
    userId: snapshotUserId,
    logger,
  });
  transport.onConnection(() => {
    void initiative.announce();
  });

  // 4e. Persistencia de API keys desde la app (ADR 0024 §6). El cliente
  //     manda `secrets:save` con las keys; las escribimos a `secrets.env`
  //     en el cwd (= app_local_data_dir en el sidecar). Aplican al
  //     reiniciar — los módulos LLM/TTS leen las keys al construirse, no
  //     en caliente. Nunca logueamos el valor.
  const unsubscribeSecrets = bus.on('secrets:save', (payload) => {
    void (async (): Promise<void> => {
      try {
        const updates: Partial<Record<ManagedKey, string>> = {};
        for (const [field, envKey] of Object.entries(SECRET_FIELD_TO_ENV)) {
          const value = (payload as Record<string, unknown>)[field];
          if (typeof value === 'string') updates[envKey] = value;
        }
        const changed = saveSecretsEnv(process.cwd(), updates);
        child.info(`secrets:save — ${changed ? 'guardado (requiere reinicio)' : 'sin cambios'}`);
        await bus.emit('secrets:saved', { ok: true, restartRequired: changed });
      } catch (err) {
        child.warn('secrets:save falló', { err });
        await bus.emit('secrets:saved', {
          ok: false,
          restartRequired: false,
          error: err instanceof Error ? err.message : 'error desconocido',
        });
      }
    })();
  });

  // 5. TTS con cadena de fallback (ADR 0020, ADR 0034 §3). El primario
  //    (`tts.active`) ya lo cargó el orquestador en `orchestrator.init`
  //    (core/orchestrator.ts); aquí se construyen los respaldos desde
  //    `tts.fallback_chain` y `tts.providers`, con SystemTTS siempre al
  //    final. Un nombre inválido lanza aquí, tras `init`.
  const modules = orchestrator.getModules();
  const primaryTts = modules.tts;
  const ttsChain: ITTSModule = buildTtsChain({
    primary: primaryTts,
    slot: options.config.modules.tts,
    loader,
    deps: { logger, bus },
    logger,
  });
  child.info(`TTS cadena: ${ttsChain.id}`);

  // 5b. AudioCache + route HTTP para servir los buffers TTS. El pipeline
  //     emite `tts:audio { url, audioId, mimeType }` apuntando aquí y el
  //     cliente hace fetch. TTL 60s sobra para que cualquier cliente
  //     descargue. El sweep timer se apaga en shutdown.
  //
  //     `simulationSpeed === 0` es la señal de "modo test" — en ese
  //     caso saltamos el audioCache y el pipeline cae al simulador
  //     legacy de `tts:audio-ended`. Necesario para que tests de
  //     integración que no levantan red real (sin Ollama, sin Letta)
  //     no se queden esperando al TTS real (que también tarda o cuelga
  //     sin API key + sin binarios del OS).
  const ttsRealEnabled = options.simulationSpeed !== 0;
  const audioCache = ttsRealEnabled ? new AudioCache() : undefined;
  if (audioCache !== undefined) {
    audioCache.start();
    transport.onRequest(createAudioRouteHandler(audioCache, logger));
  }

  // 6. System prompt pre-construido — se reusa turn a turn.
  const systemPrompt = buildSystemPrompt(options.character);

  // 7. Cablea el pipeline conversacional real. `user:message` arranca
  //    el flujo router → LLM → llm:responded → tts.synthesize → tts:audio.
  //    El cliente reproduce y emite `tts:audio-ended` cuando termina.
  //    Ver ADR 0016 y ADR 0020.
  //    Los turnos pasan por una cola única (ADR 0036 §1), que comparten los
  //    mensajes del dueño y los avisos del sistema.
  const modulesWithTtsChain = { ...modules, tts: ttsChain };
  //    Cada turno queda sellado con el ámbito que haya al aceptarlo (ADR 0037 §6).
  const turns = createTurnQueue({ bus, logger, scope: () => activity.scope() });
  if (notesSettings.reviewer !== 'none') {
    review = createReviewRunner({
      bus,
      notes: memoryManager.notes,
      query: (filter) => memoryManager.query(filter),
      reviewer: notesSettings.reviewer,
      llm: notesSettings.reviewer === 'local' ? modules.llmLocal : modules.llmCloud,
      queueIdle: () => turns.idle(),
      capStatus: () => usageMeter?.capStatus() ?? 'unknown',
      ...(usageMeter !== undefined ? { usage: usageMeter } : {}),
      idleMs: notesSettings.review_after_minutes * 60_000,
      timeoutMs: notesSettings.review_timeout_seconds * 1000,
      userId: snapshotUserId,
      logger,
      onChanged: () => {
        void notes.announce();
      },
    });
  }
  const disposeFlow = wireConversationFlow({
    bus,
    modules: modulesWithTtsChain,
    systemPrompt,
    logger,
    simulationSpeed: options.simulationSpeed,
    memoryReads,
    memoryFor,
    openNotes: () => notes.current(),
    senseLines,
    publicSenseLines,
    turns,
    usage: usageMeter,
    ...(audioCache !== undefined ? { audioCache } : {}),
  });
  //    Y lo que el dueño quiere oír otra vez, por la misma cola.
  const disposeVoiceRepeat = wireVoiceRepeat({
    bus,
    turns,
    memoryFor,
    tts: ttsChain,
    audioCache,
    simulationSpeed: options.simulationSpeed ?? 1,
    logger,
    ...(usageMeter !== undefined ? { usage: usageMeter } : {}),
  });

  // 7b. El turno propio (ADR 0036 §7): lo que Shiro dice sin que le escriban.
  //     Pasa por la misma cola. Lo llaman los disparos del paso 7c, que le
  //     pasan un apunte cuando a alguno le toca (ADR 0037 §5).
  const noteRaiser = createNoteRaiser({
    current: () => notes.current(),
    store: memoryManager.notes,
    logger,
  });
  const ownTurn = createOwnTurn({
    bus,
    turns,
    regulation: () => initiative.regulation(),
    capStatus: () => usageMeter?.capStatus() ?? 'unknown',
    clientCount: () => transport.clientCount,
    voice: initiativeSettings.voice,
    llmCloud: modules.llmCloud,
    llmLocal: modules.llmLocal,
    memory: privateView,
    memoryReads,
    tts: ttsChain,
    audioCache,
    systemPrompt,
    userId: snapshotUserId,
    simulationSpeed: options.simulationSpeed ?? 1,
    senseLines,
    logger,
    ...(usageMeter !== undefined ? { usage: usageMeter } : {}),
    // El apunte cuenta como sacado en cuanto el turno entrega su texto. La
    // lista que tiene la app lleva esa cuenta: se le manda otra vez.
    onNoteRaised: (note) => {
      noteRaiser.markRaised(note);
      void notes.announce();
    },
  });

  // 7c. Los disparos (ADR 0036 §3, §5 y §6).
  const voiceActivity = createVoiceActivity({ bus, clientCount: () => transport.clientCount });
  const judge = createJudge({
    mode: initiativeSettings.judge,
    llmCloud: modules.llmCloud,
    llmLocal: modules.llmLocal,
    memory: privateView,
    memoryReads,
    userId: snapshotUserId,
    timeoutMs: initiativeSettings.judge_timeout_seconds * 1000,
    senseLines,
    logger,
    ...(usageMeter !== undefined ? { usage: usageMeter } : {}),
  });
  const spontaneous = createSpontaneous({
    bus,
    regulation: () => initiative.regulation(),
    capStatus: () => usageMeter?.capStatus() ?? 'unknown',
    queueIdle: () => turns.idle(),
    presence: () => presence.get(),
    voicePlaying: () => voiceActivity.playing(),
    // Mientras el dueño juega o está en directo, lo espontáneo calla (ADR 0036 §6).
    activity: () => activity.get(),
    // Con un programa de llamadas delante en el equipo, o en una llamada de
    // Discord aunque no esté delante, también (ADR 0038 §5).
    inCall: () => computer.inCall() || discord.inCall(),
    judge,
    ownTurn,
    notes: noteRaiser,
    ...(initiativeStore !== undefined ? { store: initiativeStore } : {}),
    logger,
  });
  const triggers = createTriggers({
    bus,
    presence: () => presence.get(),
    clientCount: () => transport.clientCount,
    regulation: () => initiative.regulation(),
    spontaneous,
    returnAfterMs: initiativeSettings.return_after_minutes * 60_000,
    greetingAfterMs: initiativeSettings.greeting_after_minutes * 60_000,
    opinionAfterMs: initiativeSettings.opinion_after_minutes * 60_000,
    breakAfterMs: initiativeSettings.break_after_minutes * 60_000,
    breakRestMs: initiativeSettings.break_rest_minutes * 60_000,
    improveAfterFailures: initiativeSettings.improve_after_failures,
    logger,
  });
  transport.onConnection(() => {
    triggers.clientConnected();
  });

  // 7d. Los recordatorios (ADR 0036 §6): el turno que los dice y el ejecutor
  //     que decide cuándo.
  let reminders: ReminderRunner | undefined;
  if (reminderStore !== undefined) {
    // La voz gratis para cuando se alcanza el tope (§9) es la del sistema. Si
    // ya es la voz activa, es esa misma, con su configuración; si no, una
    // como la del final de la cadena. Sin ella, el aviso sale solo en texto.
    const ttsSlot = options.config.modules.tts;
    let freeTts: ITTSModule | undefined;
    if (ttsSlot.active === 'SystemTTS') {
      freeTts = primaryTts;
    } else {
      try {
        freeTts = loader.load<ITTSModule>('SystemTTS', ttsSlot.providers?.SystemTTS ?? {}, {
          logger,
          bus,
        });
      } catch (err) {
        child.warn('sin voz del sistema para los recordatorios al llegar al tope', { err });
      }
    }
    const turn = createReminderTurn({
      bus,
      turns,
      capStatus: () => usageMeter?.capStatus() ?? 'unknown',
      voice: initiativeSettings.voice,
      llmCloud: modules.llmCloud,
      llmLocal: modules.llmLocal,
      memory: privateView,
      memoryReads,
      tts: ttsChain,
      ...(freeTts !== undefined ? { freeTts } : {}),
      audioCache,
      systemPrompt,
      userId: snapshotUserId,
      simulationSpeed: options.simulationSpeed ?? 1,
      senseLines,
      logger,
      ...(usageMeter !== undefined ? { usage: usageMeter } : {}),
    });
    const notices = createNoticeRouter({
      bus,
      settings: noticesSettings,
      hidden: publicMode,
      userId: snapshotUserId,
      logger,
    });
    reminders = createReminderRunner({
      store: reminderStore,
      presence: () => presence.get(),
      clientCount: () => transport.clientCount,
      queueIdle: () => turns.idle(),
      voicePlaying: () => voiceActivity.playing(),
      // Con un modo público puesto, los avisos esperan a que el dueño lo quite (§6).
      publicMode,
      turn,
      // Lo que se dice sin nadie delante sale además por las vías que su
      // importancia alcance (nota de SE-2).
      notify: notices.raise,
      logger,
    });
  }

  const triggerTicker = setInterval(() => {
    // Los encargos van primero: encolan su turno en el mismo tic y un saludo
    // o una vuelta encuentran la cola ocupada (ADR 0036 §6).
    reminders?.tick();
    triggers.tick();
    review?.tick();
  }, TRIGGER_TICK_MS);
  triggerTicker.unref();

  // 8. Self-improvement (ADR 0023). Solo se activa con `selfdev.enabled: true`
  //    (apagado por defecto, P-01) y en entorno de desarrollo (repo clonado +
  //    git/gh en el PATH); en el binario instalado queda apagado (lo
  //    auto-detecta `wireSelfDev`). El reporte hablado reusa la
  //    cadena TTS vía `announce`; el PR final pasa por un gate DEDICADO
  //    (`selfDevGate`) — distinto del gate del pipeline conversacional pero
  //    escuchando el mismo `tool:approval`, así reusa el modal del cliente.
  //
  //    En modo test (`simulationSpeed === 0`) se omite: no queremos spawnear
  //    git/gh de detección en la suite (igual que se salta el TTS real).
  let disposeSelfDev: () => void = () => undefined;
  if (ttsRealEnabled) {
    const selfDevGate = createApprovalGate(bus, logger);
    // El reporte hablado es un aviso del sistema: un turno más de la cola,
    // con el texto que arma el código (ADR 0036 §1, nota del 2026-12-02 en el
    // ADR 0023).
    const notice = createSystemNotice({
      bus,
      turns,
      tts: ttsChain,
      audioCache,
      userId: snapshotUserId,
      simulationSpeed: options.simulationSpeed ?? 1,
      logger: child,
      usage: usageMeter,
      // Opción B (ADR 0023 Fase 2): el reporte también se guarda como turno
      // `assistant`, así aparece en el chat al recargar. Fire-and-forget por
      // el WAL.
      // Se guarda donde se dijo: lo dicho en directo, en el almacén público.
      onDelivered: (text, emotion, scope) => {
        void (scope === 'public' ? publicMemory : memoryManager)
          .save(buildSelfDevAnnounceTurn(text, emotion, snapshotUserId))
          .catch((err: unknown) => {
            child.warn('persistir el reporte de self-dev falló — se ignora', { err });
          });
      },
    });
    // La sesión deja el reporte en la cola y no espera a que se diga: con un
    // turno del dueño delante puede tardar, y hasta entonces la sesión
    // seguiría figurando como en curso.
    const announce = (text: string, emotion: EventMap['llm:responded']['emotion']): void => {
      void notice(text, emotion);
    };
    // Persiste el final de la sesión como turno `role:'tool'` (memoria interna,
    // filtrada del chat) — así Shiro recuerda qué propuso. Ver `selfdev-memory`.
    const persist = (outcome: SelfDevOutcome): void => {
      void memoryManager
        .save(buildSelfDevToolTurn(outcome, snapshotUserId))
        .catch((err: unknown) => {
          child.warn('persistir la sesión de self-dev falló — se ignora', { err });
        });
    };
    const selfDev = await wireSelfDev({
      bus,
      modules,
      config: options.config,
      logger,
      userId: snapshotUserId,
      approvalGate: selfDevGate,
      announce,
      persist,
      usage: usageMeter,
    });
    disposeSelfDev = () => {
      selfDev.dispose();
      selfDevGate.dispose();
    };
  }

  const shutdown = async (): Promise<void> => {
    clearInterval(triggerTicker);
    review?.dispose();
    reminders?.dispose();
    triggers.dispose();
    spontaneous.dispose();
    judge.dispose();
    voiceActivity.dispose();
    disposeFlow();
    disposeVoiceRepeat();
    disposeSelfDev();
    turns.dispose();
    presence.dispose();
    activity.dispose();
    initiative.dispose();
    unsubscribeHealth();
    cloudKey.dispose();
    disposeMemoryClear();
    notes.dispose();
    await live.dispose();
    senses.dispose();
    await senseHub.dispose();
    unsubscribeSecrets();
    audioCache?.stop();
    await memoryManager.stop();
    await publicMemory.stop();
    usageLedger?.close();
    presenceStore?.close();
    initiativeStore?.close();
    reminderStore?.close();
    await orchestrator.shutdown();
    await transport.close();
    child.info('core-host apagado');
  };

  // Los sentidos empiezan a leer ahora, con todo montado. Uno que no arranca
  // queda en `failing` y lo demás sigue como si no existiera.
  senseHub.start();
  // Y el canal del chat, si el servidor arranca con un modo público ya puesto.
  live.sync();

  // Lo último: empezar a atender. Quien conecte desde ahora encuentra todos
  // los manejadores puestos.
  transport.acceptConnections();

  if (options.warmUpLocalModel === true) {
    const { llmLocal } = orchestrator.getModules();
    // `warmUp` promete no lanzar, pero el módulo es intercambiable: un fallo
    // suyo no puede tumbar un servidor que ya está atendiendo.
    void Promise.resolve()
      .then(() => llmLocal.warmUp?.())
      .catch((err: unknown) => {
        child.warn('no se pudo dejar cargando el modelo local', { err });
      });
  }

  child.info(
    `core-host listo en puerto ${transport.port}${options.path ?? '/bus'} (personaje: ${options.character.identity.name})`,
  );

  return {
    bus,
    orchestrator,
    transport,
    presence,
    logger,
    character: options.character,
    systemPrompt,
    ownTurn,
    triggers,
    ...(reminders !== undefined ? { reminders } : {}),
    ...(review !== undefined ? { review } : {}),
    publicMemory,
    senses: senseHub,
    shutdown,
  };
}
