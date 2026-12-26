/**
 * Mapa central de eventos del sistema — `EventMap`.
 *
 * Cada entrada es:
 *   '<modulo>:<verbo>': <forma del payload>
 *
 * Convención de naming (ver ADR 0005):
 * - Módulo en kebab-case minúscula: `stt`, `llm`, `tts`, `avatar`, `memory`.
 * - Eventos discretos: verbo en participio/pasado (`transcribed`,
 *   `responded`, `failed`, `saved`).
 * - Eventos de stream: verbo en presente (`chunk`, `tick`).
 * - Eventos del propio bus o sistema: prefijo `bus:` o `system:`.
 * - Eventos disparados por el usuario via cliente: prefijo `user:`.
 *
 * Cada evento añadido aquí es **automáticamente type-safe** en
 * `bus.emit` y `bus.on`. Si añades uno, considera también documentarlo
 * en `docs/architecture.md` (sección Mapeo state ↔ EventBus).
 */

import type { ActivityMode } from './activity.js';
import type { Emotion } from './emotions.js';
import type { InitiativeLevel } from './initiative.js';
import type { ChannelState } from './live.js';
import type { MemoryEntry } from '../interfaces/IMemoryModule.js';
import type { MemoryClearRejection, MemoryClearScope } from './memory-clear.js';
import type { MemoryScope } from './memory-scope.js';
import type { Note } from './notes.js';
import type { NoticeChannel, NoticeImportance } from './notices.js';
import type { SenseFacts, SenseStatus } from './senses.js';
import type { ToolReport } from './tool-report.js';
import type { TurnOrigin, TurnOutcome, TurnTrigger } from './turn.js';
import type { TurnFailureReason } from './turn-failure.js';

/*
 * EventMap es deliberadamente un interface con keys literales para que
 * `keyof EventMap` produzca una union de strings, no un indexed type.
 */

/**
 * Última copia de seguridad de la memoria, leída de `last-backup.json` (lo
 * escribe `npm run backup`). Solo fechas: no dice dónde está la copia.
 */
export interface LastBackupInfo {
  /** ISO de la última copia, lleve o no el volcado de Letta. */
  at: string;
  /** La última copia llevaba también el volcado de Letta. */
  complete: boolean;
  /** ISO de la última copia completa; `null` si nunca hubo una. */
  lastCompleteAt: string | null;
}

/** Estado de un servicio externo en el healthcheck del sistema. */
export type ServiceStatus = 'ok' | 'down';

/**
 * Reporte de salud del sistema que el `core-host` produce chequeando los
 * servicios externos (Ollama, Letta, Whisper) y la presencia de las API
 * keys. Lo consume Sistema, en el cliente, para mostrar qué falta y
 * cómo arreglarlo. El chequeo es **server-side** (el sidecar tiene acceso
 * de red directo y conoce `process.env`), evitando problemas de CORS si
 * el webview intentara los fetches.
 *
 * **Nunca incluye el valor de las keys** — solo su presencia (boolean).
 */
export interface SystemHealthReport {
  services: {
    /** Ollama (`/api/tags`) — LLM local + clasificador del router. */
    ollama: ServiceStatus;
    /** Letta (`/v1/health/`) — memoria semántica. */
    letta: ServiceStatus;
    /** Microservicio Whisper (`/health`) — STT. */
    whisper: ServiceStatus;
  };
  secrets: {
    /** `ANTHROPIC_API_KEY` presente (LLM cloud / Claude). */
    anthropic: boolean;
    /** `ELEVENLABS_API_KEY` presente (TTS de respaldo de Gemini). */
    elevenlabs: boolean;
    /** `GEMINI_API_KEY` presente (TTS primary, voz diseñada; ADR 0034). */
    gemini: boolean;
  };
  /**
   * Caducidad de la voz diseñada de Gemini (ADR 0034 §5). Solo existe si
   * `GeminiTTS` está en la cadena de TTS (con `unknown` si no se pudo
   * comprobar, p. ej. sin clave); se consulta una vez al arrancar y se
   * reutiliza. Puede faltar en los informes previos a que termine la consulta. Estado derivado: nunca lleva la clave.
   */
  geminiVoice?: GeminiVoiceStatus;
  /**
   * Lo que le falta a un servicio que **responde** para poder usarse. Ausente
   * cuando todo lo vivo está listo, o cuando no se pudo averiguar.
   */
  readiness?: ServiceReadiness;
  /**
   * Última copia de seguridad de la memoria (P-11a). Ausente si no se ha
   * hecho ninguna, o si la anotación no se pudo leer.
   */
  lastBackup?: LastBackupInfo;
  /** ISO timestamp del momento del chequeo. */
  checkedAt: string;
}

/**
 * Diferencia entre vivo y listo (R-280): un servicio puede contestar a su
 * healthcheck y aun así no servir.
 */
export interface ServiceReadiness {
  /** Modelos de la configuración que Ollama no tiene descargados. */
  ollamaMissingModels?: string[];
  /**
   * Whisper transcribe en CPU (`cpu`: funciona, más lento) o responde pero
   * todavía carga el modelo (`loading`: aún no transcribe). Hoy el servicio no
   * abre el puerto hasta cargar el modelo, así que `loading` no llega: mientras
   * carga, sale como caído. El valor queda previsto para cuando cargue en
   * segundo plano.
   */
  whisper?: 'loading' | 'cpu';
  /**
   * La clave de la nube está, pero el último turno que la usó acabó con la
   * nube rechazándola (`auth`) o sin cuota ni saldo (`quota`). Se borra cuando
   * la nube vuelve a responder. No se comprueba con una petición de prueba.
   */
  cloud?: 'auth' | 'quota';
}

/**
 * Estado de la voz diseñada de Gemini. `unknown` cubre sin clave, sin
 * `voice_id`, error de red y respuesta ilegible.
 */
export interface GeminiVoiceStatus {
  status: 'ok' | 'expiring' | 'expired' | 'missing' | 'unknown';
  /** Caducidad (ISO 8601 UTC). */
  expiresAt?: string;
  /** Días completos que faltan para caducar (0 si caduca en menos de un día). */
  daysLeft?: number;
}

export interface EventMap {
  // ─── Bus / sistema ──────────────────────────────────────────────────
  /**
   * Se emite una sola vez en el arranque, cuando el EventBus termina
   * de instanciarse y registrarse en el Orchestrator.
   */
  'bus:ready': { startedAt: string };

  /**
   * El cliente pide un (re)chequeo de salud del sistema. El `core-host`
   * responde con `system:health`. Sin payload relevante — `requestedBy`
   * es opcional para diagnóstico.
   */
  'system:health-check': { requestedBy?: string };

  /**
   * Reporte de salud del sistema. El `core-host` lo emite al arrancar,
   * al conectar un cliente nuevo, y en respuesta a `system:health-check`.
   * El cliente lo enseña en Sistema. Ver ADR 0024 §6.
   */
  'system:health': SystemHealthReport;

  /**
   * El cliente envía API keys para persistirlas en el binario empaquetado
   * (sin tener que tocar `.env` a mano). El `core-host` las escribe a un
   * `secrets.env` en su directorio de datos; tomarán efecto al reiniciar
   * la app (los módulos LLM/TTS leen las keys al construirse). Ver ADR
   * 0024 §6.
   *
   * Cada campo es opcional: solo se actualiza el que llega. Un string
   * vacío **borra** esa key. El valor viaja por el WS local (mismo origen
   * que el resto del bus) y nunca se loguea.
   */
  'secrets:save': { anthropic?: string; elevenlabs?: string; gemini?: string };

  /**
   * Ack del `core-host` tras intentar persistir las keys. `restartRequired`
   * es `true` cuando se guardó algo nuevo: el cliente avisa al usuario que
   * reinicie para aplicarlas.
   */
  'secrets:saved': { ok: boolean; restartRequired: boolean; error?: string };

  // ─── Usuario (origen: cliente desktop, mobile, etc.) ────────────────
  /**
   * El usuario envió un mensaje de texto (escribió + Enter, o el STT
   * entregó una transcripción final). Lo emiten los clientes; el core-host
   * abre con él un turno y lo pone en la cola (ADR 0036).
   *
   * `messageId`, opcional, es un id corto que pone el cliente y que vuelve en
   * `turn:accepted`: dice qué turno es el de cada mensaje.
   */
  'user:message': { text: string; userId: string; messageId?: string };

  // ─── STT (entrada de voz) ───────────────────────────────────────────
  /**
   * El micrófono empezó a capturar audio. UI muestra indicador de
   * escucha activa.
   */
  'stt:listening': { userId: string };

  /**
   * Transcripción parcial — el usuario sigue hablando. Útil para
   * mostrar texto en vivo mientras dicta. `text` es acumulativo.
   */
  'stt:partial': { text: string; userId: string };

  /**
   * Transcripción definitiva — VAD detectó fin de turno o el usuario
   * paró el push-to-talk. El cliente típicamente emite `user:message`
   * a continuación.
   */
  'stt:transcribed': { text: string; userId: string; isFinal: true };

  // ─── Router (decisión local vs cloud) ───────────────────────────────
  /**
   * El HybridRouter decidió qué tier de LLM atiende el mensaje. La UI
   * lo usa para mostrar "Pensando con Qwen/Claude". `turnId` dice de qué
   * turno.
   */
  'router:routed': { tier: 'local' | 'cloud'; userId: string; turnId: string };

  // ─── LLM (respuesta) ────────────────────────────────────────────────
  /**
   * Chunk de stream del LLM. `text` es el delta nuevo, no acumulativo.
   * Permite al TTS empezar a hablar antes de que termine el LLM.
   */
  'llm:chunk': { text: string; userId: string };

  /**
   * El texto de un turno, entregado. La UI actualiza subtítulos y el avatar
   * cambia expresión. Si emoción no se infiere, queda 'neutral'. No siempre
   * lo escribe un modelo: ver `tier` y `fallback` (ADR 0036 §11).
   */
  'llm:responded': {
    text: string;
    emotion: Emotion;
    userId: string;
    /**
     * Qué modelo escribió el texto. Falta cuando no lo escribió ninguno: un
     * aviso del sistema o el texto fijo de un recordatorio.
     */
    tier?: 'local' | 'cloud';
    /** ms desde user:message hasta esta emisión. */
    latencyMs: number;
    /**
     * Id del turno, el de su `turn:accepted`. En un turno del dueño es
     * también el id de su mensaje en la memoria.
     */
    turnId: string;
    /** Quién abrió el turno. */
    origin: TurnOrigin;
    /** Solo en los turnos propios: qué lo disparó. */
    trigger?: TurnTrigger;
    /**
     * Presente cuando el texto es el fijo de un recordatorio porque el modelo
     * falló al redactarlo. Un turno del dueño que falla no responde nada.
     */
    fallback?: true;
  };

  /**
   * Un LLM no pudo responder. `reason` es una lista cerrada: el texto del
   * error no sale del servidor. El turno puede seguir con el otro modelo; si
   * después llega un `llm:responded`, solo falló ese `tier`. Si no llega, el
   * turno acaba con `turn:ended` y `failed`, sin texto ni voz: contarlo es del
   * cliente. Ver las notas del 2026-11-14 y del 2026-12-25 en ADR 0016.
   * `turnId` dice en qué turno.
   */
  'llm:failed': {
    reason: TurnFailureReason;
    tier: 'local' | 'cloud';
    userId: string;
    turnId: string;
  };

  // ─── Turnos (ADR 0036) ──────────────────────────────────────────────
  /**
   * El core-host aceptó un turno y lo puso en la cola. `turnId` va en todo lo
   * que el core emita después sobre él. `messageId` es el que puso el cliente
   * en su mensaje, si puso alguno: dice qué turno es el de cada mensaje.
   */
  'turn:accepted': {
    turnId: string;
    origin: TurnOrigin;
    /** Solo en los turnos propios. */
    trigger?: TurnTrigger;
    messageId?: string;
    /**
     * El ámbito del turno, que fija el servidor al aceptarlo y no cambia
     * (ADR 0037 §6). Si falta, es `private`.
     */
    scope?: MemoryScope;
    userId: string;
  };

  /**
   * Un turno acabó su parte del servidor, y cómo. La voz de la respuesta puede
   * seguir sonando en el cliente: la cola no la espera.
   */
  'turn:ended': { turnId: string; origin: TurnOrigin; outcome: TurnOutcome; userId: string };

  /**
   * Un cliente pide parar un turno, esté en la cola o en marcha (ADR 0036
   * §2). El turno acaba con su `turn:ended`, que dice `cancelled`. Con un
   * turno que ya acabó o que no existe no pasa nada.
   */
  'turn:cancel': { turnId: string; userId: string };

  /**
   * Lo que el cliente cuenta de sí mismo, al conectar y cuando cambia algo
   * (ADR 0036, §4): si su ventana está a la vista, si tiene la voz silenciada
   * y si el dueño tiene un mensaje a medias. De ese mensaje viaja un sí o un
   * no, nunca el texto. Es de cliente a servidor.
   */
  'presence:reported': { visible: boolean; muted: boolean; composing: boolean; userId: string };

  /**
   * El dueño duerme o despierta a Shiro, o pone su modo de actividad, desde
   * los controles de la app (ADR 0035 §7). De cliente a servidor. `activity`
   * solo viaja con la acción `activity`. El servidor atiende por ahora solo
   * esa acción (ADR 0037 §12): dormir y despertar llegan con AV-4.
   */
  'presence:set': {
    action: 'sleep' | 'wake' | 'activity';
    activity?: ActivityMode;
    userId: string;
  };

  /**
   * El servidor anuncia el estado de Shiro y el modo de actividad del dueño
   * (ADR 0035 §7). Sale al cambiar y al conectar un cliente. `scope` dice el
   * ámbito de los turnos que se acepten con ese modo (ADR 0037 §6). Al poner
   * un modo público sale después de cortar los turnos privados que hubiera
   * en cola o en marcha.
   */
  'presence:changed': {
    state: 'awake' | 'asleep';
    activity: ActivityMode;
    reason: 'idle' | 'asked' | 'schedule' | 'interaction' | 'activity';
    scope: MemoryScope;
    userId: string;
  };

  // ─── Iniciativa (ADR 0036 §8) ───────────────────────────────────────
  /**
   * El dueño cambia el nivel de iniciativa en la app. De cliente a servidor;
   * solo viaja un nivel de la lista cerrada.
   */
  'initiative:set': { level: InitiativeLevel; userId: string };

  /**
   * El servidor anuncia a los clientes el nivel vigente y si los turnos
   * propios llegaron a su tope del mes. Sale al cambiar el nivel y al
   * conectar un cliente.
   */
  'initiative:changed': { level: InitiativeLevel; capReached: boolean; userId: string };

  // ─── Sentidos (ADR 0038 §10) ────────────────────────────────────────
  /**
   * El servidor cuenta a los clientes cómo va un sentido encendido: su
   * estado y, si lee del propio equipo, sus datos. Sale al cambiar y al
   * conectar un cliente. Es solo para enseñarlo: el servidor no lo escucha,
   * así que uno falso que mande un cliente no cambia ningún dato. Con un modo
   * público puesto ninguno lleva datos, y los de un sentido de red no viajan
   * mientras el bus no tenga token. Cada evento sustituye al anterior del
   * mismo sentido: uno sin `facts` dice que no hay datos que enseñar, y quien
   * lo pinta borra los que tuviera.
   */
  'sense:changed': { id: string; status: SenseStatus; facts?: SenseFacts; userId: string };

  // ─── Avisos (ADR 0036, nota de SE-2) ────────────────────────────────
  /**
   * El servidor pide a los clientes que saquen un aviso por una vía de fuera
   * del chat: un evento por vía. Cada cliente lo enseña si sabe usar esa vía
   * y el dueño la activó en él: con `desktop`, la notificación del sistema.
   * Hoy sale cuando un recordatorio se dice sin nadie delante y su
   * importancia llega al mínimo de la vía. `text` va en una línea y ya
   * recortado; si el dueño no quiere el texto en esa vía, dice solo que hay
   * un aviso. Con un modo público puesto no sale ninguno. El servidor no lo
   * escucha, y el que le llegue de un cliente no lo reenvía a los demás.
   */
  'notice:raised': {
    /** El mismo en todas las vías por las que sale un aviso. */
    id: string;
    importance: NoticeImportance;
    channel: NoticeChannel;
    text: string;
    /** El turno que dijo el aviso en el chat, si lo hay. */
    turnId?: string;
    userId: string;
  };

  // ─── Directos (ADR 0039 §12) ────────────────────────────────────────
  /**
   * El servidor cuenta a los clientes cómo va la faceta de los directos: si
   * está encendida en la configuración y, si tiene un canal encendido, cómo
   * va y cuántos mensajes del chat le llegan por minuto. Sale al cambiar y
   * al conectar un cliente. Es solo para enseñarlo: el servidor no lo
   * escucha, así que uno falso que mande un cliente no cambia nada. No lleva
   * texto del chat ni nombres de quien escribe: solo un recuento. Cada
   * evento sustituye al anterior. El pánico y lo gastado llegan con D-2.
   */
  'live:changed': {
    /** `false`: la faceta está apagada en la configuración. */
    enabled: boolean;
    /** El canal del chat. Falta si no hay ninguno encendido. */
    channel?: { id: string; state: ChannelState; messagesPerMinute: number };
    userId: string;
  };

  // ─── Tiempos del turno ──────────────────────────────────────────────
  /**
   * Cuánto tardó cada etapa de un turno, en milisegundos. Lo emite el
   * core-host al final, cuando la voz de la respuesta ya está sintetizada:
   * `latencyMs` de `llm:responded` se corta antes, al tener el texto.
   *
   * `stages` lleva solo las etapas que ocurrieron (si el turno falla antes
   * de guardar la respuesta, no hay `persist`). `totalMs` va desde que
   * llegó `user:message` hasta que el audio quedó listo para pedirse; en un
   * turno que falló, hasta que falló. `tier` es el modelo que contestó: falta
   * si el turno falló.
   *
   * No se emite si la voz no llegó a salir porque el turno se canceló o
   * porque el dueño lo dejó atrás con otro mensaje (ADR 0036 §1 y §2).
   */
  'turn:measured': {
    userId: string;
    turnId: string;
    origin: TurnOrigin;
    tier?: 'local' | 'cloud';
    stages: { route?: number; context?: number; llm?: number; persist?: number; tts?: number };
    totalMs: number;
  };

  /**
   * Lo gastado en el mes y el tope de los turnos propios (ADR 0036 §9). El
   * core-host lo emite al conectar un cliente y al acabar un turno con gasto.
   * Los dólares son una estimación con la tabla de precios de la
   * configuración: manda la factura del proveedor.
   */
  'usage:reported': {
    /** Mes en hora local del servidor, 'AAAA-MM'. */
    month: string;
    /** Dólares estimados del mes por origen del turno. */
    usd: Record<TurnOrigin, number>;
    /** Tope mensual de los turnos propios (`initiative.monthly_cap_usd`). */
    capUsd: number;
    /** Lo gastado por los turnos propios (`usd.shiro`) llega al tope. */
    capReached: boolean;
    /** Llamadas de pago sin precio en la tabla: la suma se queda corta. */
    unpricedCalls: number;
    /** `false` si alguna anotación no se pudo guardar. */
    complete: boolean;
    /** Cuándo se comprobaron los precios ('AAAA-MM-DD'), si la configuración lo dice. */
    pricesCheckedOn?: string;
  };

  // ─── TTS (salida de voz) ────────────────────────────────────────────
  /**
   * Audio sintetizado disponible para reproducir. El `core-host` cachea
   * el buffer en memoria y expone una URL HTTP efímera; cada cliente
   * conectado decide si lo reproduce (toggle de mute por cliente). Ver
   * ADR 0020, decisión 3.
   *
   * `url` es la **ruta** del audio en el core-host (`/audio/<id>.<ext>`),
   * sin servidor ni puerto: cada cliente la resuelve contra el origen de su
   * conexión al bus, que es quien sabe cómo se llega al core-host desde su
   * máquina (enmienda del 2026-11-19 del ADR 0020). `mimeType` ayuda al
   * cliente a configurar el elemento `<audio>`. `duration` no viene del
   * server — el cliente la mide post-fetch.
   */
  'tts:audio': {
    url: string;
    audioId: string;
    mimeType: string;
    userId: string;
    /** El turno del que es la voz. */
    turnId: string;
  };
  /**
   * Cancelación de la reproducción en curso. El cliente lo emite cuando
   * detecta nuevo input mientras Shiro habla (PTT o user:message). El
   * server invalida el `audioId` del cache; clientes que reproducían ese
   * id paran el audio. Ver ADR 0020, decisión 4.
   */
  'tts:cancel': { audioId: string; userId: string };
  /**
   * El cliente empezó a reproducir el audio: la voz ya se oye. El core-host
   * lo usa para registrar la latencia hasta el primer audio (P-16). Solo lo
   * emite un cliente que reproduce: uno silenciado no lo manda.
   */
  'tts:audio-started': { audioId: string; userId: string };
  /**
   * El cliente terminó de reproducir el audio. La UI quita subtítulos y
   * el avatar vuelve a idle. El cliente lo emite cuando el
   * `HTMLAudioElement` dispara `ended` (o tras `tts:cancel`).
   *
   * Sin `audioId` lo emite el core-host: ese turno se quedó sin voz.
   * `turnId` dice cuál, para no dar por acabada otra que esté sonando.
   */
  'tts:audio-ended': { userId: string; audioId?: string; turnId?: string };
  /**
   * El dueño quiere oír otra vez algo que Shiro ya dijo. `text` tiene que ser
   * ese mensaje, igual: el server lo busca en la memoria del ámbito en que se
   * pide y, si no consta, no dice nada. `turnId` lo pone el cliente (hasta 128
   * caracteres); lo lleva la voz (`tts:audio`) y sirve para cancelarlo.
   *
   * Es un turno de origen `system` y no trae `llm:responded`. Si no sale voz,
   * llega `tts:audio-ended`. Ver la nota del 2026-12-25 en ADR 0020.
   */
  'tts:repeat': { turnId: string; text: string; userId: string };

  // ─── Tools agénticas (aprobación, ADR 0022 §4) ─────────────────────
  /**
   * El pipeline pide aprobación humana antes de ejecutar una tool `confirm`
   * (`fs:write`, `fs:delete`, `shell:exec`). El loop tool-use queda
   * **pausado** hasta que el cliente responde con `tool:approval` (mismo
   * `requestId`). El cliente materializa un modal de aprobación.
   */
  'tool:requires-approval': {
    /** Correlaciona la petición con su respuesta `tool:approval`. */
    requestId: string;
    /** Id namespaced de la tool (p.ej. `fs:write`). */
    toolId: string;
    /** Nombre LLM-safe de la tool (p.ej. `fs_write`). */
    toolName: string;
    /** Resumen legible de lo que se va a ejecutar (args truncados). */
    argsPreview: string;
    /**
     * El turno que pide el permiso. No lo llevan las peticiones de self-dev,
     * que no es un turno (ADR 0036 §1).
     */
    turnId?: string;
    userId: string;
  };
  /**
   * Decisión del usuario sobre una `tool:requires-approval`. La emite el
   * cliente al pulsar "Permitir una vez" (`approved:true`) o "Cancelar"
   * (`approved:false`). El server ejecuta la tool o la cancela.
   */
  'tool:approval': { requestId: string; approved: boolean; userId: string };
  /**
   * Shiro hizo algo con una herramienta en un turno del dueño, o no llegó a
   * hacerlo. Sale al acabar cada acción, antes de la respuesta del turno. No
   * lo emiten las sesiones de self-dev ni un turno ya cancelado.
   */
  'tool:reported': ToolReport & { turnId: string; userId: string };

  // ─── Self-improvement (ADR 0023) ───────────────────────────────────
  /**
   * Progreso de una sesión de self-dev. La emite el `SelfDevSession` al
   * pasar de fase (setup → generar → eval → fix → PR → done). El cliente
   * muestra un indicador de estado discreto. No bloquea nada — es
   * informativo. Las **aprobaciones** (arrancar sesión / crear PR) NO van
   * por aquí: reusan `tool:requires-approval`/`tool:approval` (tools
   * `selfdev:propose` y `gh:pr-create` son `confirm`).
   */
  'selfdev:progress': {
    /** Correlaciona los eventos de una misma sesión. */
    sessionId: string;
    /** Tema libre que arrancó la sesión (para mostrar "trabajando en …"). */
    topic: string;
    /** Fase actual del flujo. */
    phase: 'setup' | 'generating' | 'eval' | 'fixing' | 'pr' | 'done';
    /** Detalle opcional legible (p.ej. qué check del eval falló). */
    message?: string;
  };
  /**
   * Fin de una sesión de self-dev. `ok:true` → PR abierto (`prUrl`).
   * `ok:false` → abortó (eval rojo tras los reintentos, PR no aprobado,
   * o error); `reason` lo explica y `branch` queda para inspección manual.
   */
  'selfdev:done': {
    sessionId: string;
    topic: string;
    ok: boolean;
    /** URL del PR si se creó (`ok:true`). */
    prUrl?: string;
    /** Rama `shiro/<topic>` (queda viva si `ok:false` para revisar). */
    branch?: string;
    /** Motivo del fallo cuando `ok:false`. */
    reason?: string;
  };

  // ─── Memoria (sincronización con cliente) ───────────────────────────
  /**
   * Snapshot del historial reciente que el server empuja al detectar
   * una nueva conexión WebSocket. El cliente hidrata su reducer con
   * estos `entries` para que el chat sobreviva a recargas del navegador
   * (la memoria de verdad vive en Letta + WAL, ver ADRs 0017 y 0018).
   *
   * El reducer del cliente aplica el snapshot **solo si su historial
   * está vacío** — clientes que ya tienen turnos en sesión lo ignoran
   * (idempotencia). Ver `companion-reducer.ts`.
   *
   * `scope` es el ámbito del historial (ADR 0037 §6): con un modo público
   * puesto solo lleva lo público. Sale también al cambiar de ámbito, y
   * entonces el cliente sustituye lo que enseñaba. Si falta, es `private`.
   * En un historial privado cada entrada dice de qué almacén salió.
   *
   * `pendingTurnIds`: los mensajes del dueño que siguen sin acabar. Quien
   * conecta a mitad de un turno no vio su `turn:accepted`, y sin esto no
   * distingue un turno que sigue en marcha de uno que falló.
   */
  'memory:snapshot': {
    entries: MemoryEntry[];
    scope?: MemoryScope;
    pendingTurnIds?: string[];
    userId: string;
  };

  // ─── Memoria (borrar a petición del dueño, P-11b) ───────────────────
  /**
   * Primer paso para borrar memoria: el cliente pide el recuento de un
   * alcance. **No borra nada.** El servidor contesta con
   * `memory:clear-previewed`. Ver la nota 2026-11-28 del ADR 0017.
   */
  'memory:clear-preview': { scope: MemoryClearScope; userId: string };
  /**
   * Respuesta a `memory:clear-preview`: cuántos turnos se borrarían y la
   * ficha con la que confirmarlo. La ficha caduca en `expiresAt`, vale una
   * sola vez y deja de valer si se pide otro recuento.
   */
  'memory:clear-previewed': {
    scope: MemoryClearScope;
    /** Turnos que entran en el periodo ahora mismo, entre los dos almacenes. */
    count: number;
    /** Cuántos de ellos son del almacén público (ADR 0037 §9). Si falta, ninguno. */
    publicCount?: number;
    /** Desde qué instante se borraría (fecha ISO). Ausente en `all`. */
    since?: string;
    token: string;
    /** Cuándo deja de valer la ficha (fecha ISO). */
    expiresAt: string;
    userId: string;
  };
  /**
   * Segundo paso: el dueño confirma con la ficha del recuento. El servidor
   * borra el periodo que enseñó en el recuento y contesta `memory:cleared`,
   * o `memory:clear-rejected` si la ficha no vale.
   */
  'memory:clear': { token: string; userId: string };
  /**
   * El borrado se hizo. Los clientes quitan de su chat los turnos desde
   * `since` (todos, si no viene).
   */
  'memory:cleared': {
    scope: MemoryClearScope;
    /** Turnos borrados de la memoria local, entre los dos almacenes. */
    deleted: number;
    /** Cuántos de ellos eran del almacén público (ADR 0037 §9). Si falta, ninguno. */
    publicDeleted?: number;
    /**
     * `true` si uno de los dos almacenes se vació y el otro falló: lo borrado,
     * borrado está, y pedirlo otra vez borra lo que quede.
     */
    incomplete?: boolean;
    since?: string;
    /**
     * `true` si en Letta aún no se ha aplicado (está apagado, o falló): el
     * servidor lo aplica solo en cuanto pueda.
     */
    lettaPending: boolean;
    userId: string;
  };
  /**
   * Un `memory:clear` que no se hizo. Con `unknown-token`, `expired` y
   * `public-mode` no se tocó nada. Con `public-mode` contesta también a un
   * `memory:clear-preview`.
   */
  'memory:clear-rejected': { reason: MemoryClearRejection; userId: string };

  /** core → clientes. Los apuntes abiertos. Sale al conectar un cliente y cuando cambia la lista. */
  'notes:reported': { notes: Note[]; userId: string };
  /** cliente → core. Borra ese apunte; no toca los turnos de los que salió. */
  'notes:delete': { id: string; userId: string };
}

/**
 * Helper: el conjunto de nombres de evento válidos como union de strings.
 * Útil en tests y validaciones que necesiten enumerar todos los eventos.
 */
export type EventName = keyof EventMap;
