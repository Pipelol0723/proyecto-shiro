# Arquitectura de Proyecto Shiro

Documento vivo. Se actualiza cuando cambia algo estructural. Para el
detalle de **por qué** se decidió algo, ver [`adr/`](adr/).

> **Última actualización**: 2026-11-12. El estado de los hitos y la hoja de
> ruta viven solo en la tabla [Roadmap del README](../README.md#roadmap). Este
> documento describe lo que hay construido (hitos 1 a 11); lo planificado
> (estación holográfica, multi-cliente) se marca como tal.
>
> **Seguridad**: el bus y `/audio` escuchan solo en `127.0.0.1` y validan el
> `Origin`, compose publica Letta y Whisper solo en `127.0.0.1`, y Whisper
> tiene topes de audio y valida el `Origin`; todo sigue sin token. La decisión
> vigente es [ADR 0027](adr/0027-autenticacion-token-bus-stt-multicliente.md), Accepted
> y en curso. Estado de cada hallazgo en la tabla SEC-xx de
> [`security-review-2026-07.md`](security-review-2026-07.md). Ver
> [Seguridad y modelo de confianza](#seguridad-y-modelo-de-confianza).

## Visión a vista de pájaro

Proyecto Shiro es un AI companion modular que se ejecuta como:

- **App desktop** — uso típico hoy. Cliente Vite+React empaquetado con
  **Tauri 2.0** como binario Windows, con el `core-host` viajando de sidecar
  (ver [Packaging Tauri](#packaging-tauri-binario-sidecar-y-updater) y ADR 0024).
- **Servicio headless** con clientes remotos (móvil, Arduino, IoT) — meta
  a medio plazo. El cerebro (core) corre como proceso/servicio
  independiente; cualquier cliente se conecta vía Transport.

Esta dualidad determina la arquitectura: un **cerebro (core)
independiente** y **clientes ligeros** que se conectan.

## Estructura del monorepo

```mermaid
graph TB
    subgraph "proyecto-shiro (monorepo)"
        Root[/"raíz<br>tooling compartido"/]

        subgraph "packages/"
            Core["core<br>cerebro headless<br>@proyecto-shiro/core<br>✅ Core + LLM + Memoria + STT + TTS + Avatar + Tools"]
            CoreHost["core-host<br>servidor Node: EventBus + módulos<br>@proyecto-shiro/core-host<br>✅ WebSocket :9876"]
            Desktop["desktop<br>cliente Vite+React (Tauri)<br>@proyecto-shiro/desktop<br>✅ orbe/Live2D + tres destinos + tema «Shiro» + PTT + TTS + aprobación tools"]
            Mobile["mobile<br>cliente futuro<br>@proyecto-shiro/mobile"]
            Arduino["arduino-bridge<br>puente Serial<br>@proyecto-shiro/arduino-bridge"]
            IoT["iot-bridge<br>MQTT/Home Assistant<br>@proyecto-shiro/iot-bridge"]
            Station["station<br>cliente de la estación holográfica<br>@proyecto-shiro/station (planificado)"]
        end

        Root --> Core
        Root --> CoreHost
        Root --> Desktop
        Root -.-> Mobile
        Root -.-> Arduino
        Root -.-> IoT
        Root -.-> Station

        CoreHost --> Core
        Desktop --> Core
        Desktop -.WebSocket.-> CoreHost
        Mobile -.-> Core
        Arduino -.-> Core
        IoT -.-> Core
        Station -.-> Core
    end

    style Core fill:#4a9eff,stroke:#333,color:#fff
    style Desktop fill:#f4b400,stroke:#333,color:#fff
    style Mobile stroke-dasharray: 5 5
    style Arduino stroke-dasharray: 5 5
    style IoT stroke-dasharray: 5 5
    style Station stroke-dasharray: 5 5
```

Las líneas punteadas son paquetes futuros o planificados. Los flujos van **del cliente
al core** (los clientes consumen el cerebro vía interfaces y eventos).

## Composición del core

```mermaid
graph LR
    subgraph "packages/core/src/"
        subgraph "core/"
            EventBus[EventBus<br>✅]
            Orchestrator[Orchestrator<br>✅]
            ModuleLoader[ModuleLoader<br>✅]
            Logger[Logger<br>✅]
            Transports[transports/<br>InProcess + WebSocket ✅]
        end

        subgraph "config/"
            Schemas[schemas.ts<br>zod ✅]
            ConfigLoader[ConfigLoader<br>✅]
        end

        subgraph "interfaces/ (contratos ✅)"
            ILLM[ILLMModule]
            ITTS[ITTSModule]
            ISTT[ISTTModule]
            IMem[IMemoryModule]
            IAv[IAvatarModule]
            IRou[IRouterModule]
            IDev[IDeviceModule]
            ITool["IToolModule /<br>IToolsRegistry"]
            ITrans[ITransport]
            IBus[IEventBus]
        end

        subgraph "modules/ (✅ implementados / ⏸️ pendientes)"
            STT["stt/<br>WhisperSTT ✅<br>(cliente HTTP del micro)"]
            TTS["tts/<br>GeminiTTS (opcional) ✅<br>ElevenLabs (primary hoy) ✅<br>SystemTTS (fallback) ✅"]
            LLM[llm/<br>Ollama / Anthropic ✅]
            Mem[memory/<br>MemoryManager → Letta SDK + LocalMemory WAL ✅]
            Av["avatar/<br>Live2DAvatar ✅ (server)<br>render + lip-sync en cliente ✅<br>VRM ⏸️"]
            Rou[router/<br>HybridRouter ✅]
            Tool["tools/<br>ToolsRegistry + FS / Shell ✅<br>(FsScope, ShellAllowlist)"]
        end

        Character[character/<br>Loader + personalidad]
        Plugins[plugins/<br>extensiones futuras]
    end

    ModuleLoader --> ILLM
    ModuleLoader --> ITTS
    ModuleLoader --> ISTT
    ModuleLoader --> IMem
    ModuleLoader --> IAv
    ModuleLoader --> IRou
    ModuleLoader --> ITool

    ConfigLoader --> Schemas
    ModuleLoader --> ConfigLoader

    ILLM -.implementa.-> LLM
    ITTS -.implementa.-> TTS
    ISTT -.implementa.-> STT
    IMem -.implementa.-> Mem
    IAv -.implementa.-> Av
    IRou -.implementa.-> Rou
    ITool -.implementa.-> Tool

    Orchestrator --> EventBus
    EventBus --> ITrans

    style EventBus fill:#4a9eff,stroke:#333,color:#fff
    style Orchestrator fill:#4a9eff,stroke:#333,color:#fff
    style ModuleLoader fill:#4a9eff,stroke:#333,color:#fff
```

**Claves de lectura:**

- Las **interfaces** son contratos. Los módulos los implementan; el
  orchestrator y el resto solo conocen los contratos.
- El **EventBus** no llama directamente a los módulos: emite eventos
  y los receptores se suscriben. Esto rompe el acoplamiento. Ver
  [ADR 0001](adr/0001-arquitectura-modular-event-driven.md).
- El **ModuleLoader** lee `config/modules.config.yaml`, valida con zod,
  instancia la clase indicada para cada slot y la registra. Ver
  [ADR 0006](adr/0006-config-validation-zod.md) y
  [ADR 0007](adr/0007-module-loader-registry.md).
- El **Orchestrator** ata todo en el arranque, emite `bus:ready` y
  ofrece un punto de entrada limpio para los clientes.

## Composición del cliente desktop

`@proyecto-shiro/desktop` (Vite + React 18 + TS strict) consume el core
como dependencia local del workspace y se conecta al `core-host` por
WebSocket. Empaquetado con Tauri 2.0 (ADR 0024). Estructura actual (ADRs
0008-0010, 0021-0024):

```
packages/desktop/src/
├── main.tsx                     ← Entry: monta React + el BusProvider
├── App.tsx                      ← Switch de destinos (y su apartado) + CompanionProvider
├── bus-context.tsx              ← BusProvider (InProcess + WebSocket al core-host)
├── use-bus.ts                   ← useBus / useBusEvent
├── layout/                      ← Sidebar, Header, TabbedPage y los destinos con sus apartados
├── state/                       ← companion-context, companion-reducer, useCompanionState
├── screens/
│   ├── Conversation/            ← ConversationScreen (escenario: `stage-view.ts` decide el estado), Composer y ChatPanel (hilo: `thread-view.ts` decide las filas; al pie, `NoticeDock`, la zona de actividad)
│   ├── Shiro/                   ← Ficha y Aspecto
│   └── System/                  ← Estado (salud), Claves (API keys) y Módulos y ajustes
├── components/
│   ├── Orb/                     ← Placeholder visual del avatar (fallback)
│   ├── Avatar/                  ← Decide Orb vs Live2D + lip-sync + expresión
│   ├── ToolApproval/            ← Modal de aprobación de tools `confirm`
│   ├── Marks/                   ← Cuadrados: estado, «en curso» y la marca
│   ├── Icons/
│   └── ErrorBoundary.tsx
├── audio/                       ← captura PTT (AudioWorklet) + useTtsPlayback
├── updater/                     ← useAppUpdater (auto-updater)
├── health/                      ← salud del sistema, useWakeUp (arranque y conexión) + useSecretsSave
├── styles/
└── themes/                      ← tema único «Shiro» (CSS vars en :root)
```

**Un solo tema, «Shiro»**, definido por CSS vars en `:root`
(`themes/shiro.css`): fondo azul casi negro, el blanco como único acento y
los colores de [`palette.json`](design/shiro-design-master/palette.json).
Los tres temas del primer cliente (kawaii, cyberpunk y editorial) y su selector
se retiraron con el paso RD-1 del rediseño (nota del 2026-12-11 en el
[ADR 0008](adr/0008-cliente-desktop-vite-react.md)). La forma también es una:
radios de 2, 4 y 6 px, nada redondo salvo el orbe y cuadrados como única marca
(`components/Marks/`). El bundle de diseño original sigue en
[`docs/design-mockup/`](design-mockup/).

### Mapeo state ↔ EventBus

El reducer del cliente se alimenta de eventos del core, y dispara
acciones cuando el usuario actúa:

| Acción del reducer      | Origen                                                                                                                                    | Evento del EventBus     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `LISTEN_START`          | `bus.on('stt:listening')` — emitido por el hook PTT al arrancar                                                                           | `stt:listening`         |
| `STT_PARTIAL`           | `bus.on('stt:partial')` — partial del microservicio whisper                                                                               | `stt:partial`           |
| `STT_FINAL`             | `bus.on('stt:transcribed')` — final del microservicio whisper                                                                             | `stt:transcribed`       |
| `USER_SAID`             | `bus.on('user:message')` — texto tipeado **o** transcrito                                                                                 | `user:message`          |
| `THINK_START`           | `bus.on('router:routed')`                                                                                                                 | `router:routed`         |
| `SHIRO_REPLY`           | `bus.on('llm:responded')`                                                                                                                 | `llm:responded`         |
| `TURN_ACCEPTED`         | `bus.on('turn:accepted')` — su turno ya tiene id: el mensaje del dueño se queda con él                                                    | `turn:accepted`         |
| `TURN_ENDED`            | `bus.on('turn:ended')` — deja de pensar; si falló sin decir por qué, lo apunta en el mensaje                                              | `turn:ended`            |
| `TURN_FAILED`           | `bus.on('llm:failed')` — un modelo no pudo contestar: el motivo cuelga del mensaje del dueño de ese turno                                 | `llm:failed`            |
| `TOOL_REPORTED`         | `bus.on('tool:reported')` — lo que hizo con una herramienta, colgado del mismo mensaje                                                    | `tool:reported`         |
| `VOICE_REPEATED`        | `bus.on('tts:repeat')` — lo emite el propio cliente: el dueño quiere oír otra vez un mensaje                                              | `tts:repeat`            |
| `VOICE_CUT`             | (sin evento) `AudioProvider` cortó la voz porque se cayó la conexión: se apunta en el mensaje que sonaba                                  | —                       |
| `TURN_MEASURED`         | `bus.on('turn:measured')` — tiempos por etapa, en la respuesta de su turno                                                                | `turn:measured`         |
| `VOICE_STARTED`         | `bus.on('tts:audio-started')` — lo emite el propio cliente cuando la voz empieza a sonar                                                  | `tts:audio-started`     |
| (sin acción)            | `bus.on('tts:audio')` → `useTtsPlayback` hace fetch + reproduce el blob                                                                   | `tts:audio`             |
| (cliente origina)       | `bus.emit('tts:cancel')` cuando el usuario interrumpe a Shiro mid-speech                                                                  | `tts:cancel`            |
| `SPEAK_END`             | `bus.on('tts:audio-ended')` — el audio acabó (lo dice el cliente) o ese turno se quedó sin voz (lo dice el server)                        | `tts:audio-ended`       |
| `HYDRATE_FROM_MEMORY`   | `bus.on('memory:snapshot')` — al conectar y al cambiar de ámbito; dice además cómo acabó lo que un corte dejó a medias                    | `memory:snapshot`       |
| `ACTIVITY_CHANGED`      | `bus.on('presence:changed')` — el modo de actividad y su ámbito; al pasar a público el chat se vacía y la voz se calla                    | `presence:changed`      |
| `MEMORY_CLEARED`        | `bus.on('memory:cleared')` — el dueño borró memoria: el chat pierde lo mismo                                                              | `memory:cleared`        |
| `MEMORY_CLEAR_SENT`     | `bus.on('memory:clear')` — este cliente confirmó un borrado; si la respuesta se pierde, la instantánea de la reconexión sustituye al chat | `memory:clear`          |
| `MEMORY_CLEAR_REJECTED` | `bus.on('memory:clear-rejected')` — el servidor lo rechazó sin borrar (salvo `failed`)                                                    | `memory:clear-rejected` |
| `NOTES_REPORTED`        | `bus.on('notes:reported')` — los apuntes abiertos, al conectar y cuando cambian                                                           | `notes:reported`        |
| (cliente origina)       | `bus.emit('notes:delete')` al borrar un apunte en Sistema                                                                                 | `notes:delete`          |
| `SENSE_CHANGED`         | `bus.on('sense:changed')` — el estado de un sentido encendido y lo que sabe, al conectar y cuando cambia                                  | `sense:changed`         |
| `LIVE_CHANGED`          | `bus.on('live:changed')` — si los directos están encendidos y cómo va el canal del chat, con sus mensajes por minuto                      | `live:changed`          |
| (sin acción)            | `bus.on('notice:raised')` → `<SystemNotices>` lo saca como notificación del sistema, si se activó en Sistema                              | `notice:raised`         |

El historial guarda solo mensajes. Lo que pasó con uno cuelga de él: en el del
dueño, las acciones (`actions`) y los modelos que fallaron (`failures`); en el
de Shiro, si se le cortó la voz (`voiceCut`). Las filas del hilo las saca de
ahí `threadItems`, y con el historial plegado `threadTail` da la última al
escenario. Los fallos y los cortes no se guardan en la memoria: al recargar la
app desaparecen, y las acciones vuelven con la instantánea.

> **Wiring voz → texto unificado**: `useCompanionState` re-emite
> `user:message` al recibir `stt:transcribed` con texto no vacío. Así
> el historial y el pipeline conversacional ven un solo camino,
> independiente de si el origen fue tipeado o hablado. El texto vacío
> (silencio puro, ruido) NO emite — evita disparar un turno en blanco.

Convenios documentados en
[ADR 0010](adr/0010-wiring-cliente-core-eventbus.md) y
[ADR 0019 §5](adr/0019-stt-faster-whisper-microservicio-python.md).

## Flujo de una conversación típica

```mermaid
sequenceDiagram
    participant User as Usuario
    participant Client as Cliente desktop<br>(React + EventBus)
    participant Mic as Micro / AudioWorklet
    participant Whisper as services/whisper<br>(Python + faster-whisper)
    participant Bus as EventBus<br>(server-side)
    participant Router as HybridRouter
    participant LLM as Ollama / Claude
    participant Mem as Memory
    participant TTS
    participant Avatar as Orbe / Live2D
    participant Speaker as Audio out

    alt Usuario escribe
        User->>Client: tipea + Enter
        Client->>Bus: emit("user:message", { text })
    else Usuario habla (push-to-talk)
        User->>Mic: keydown(Space) → captura audio
        Client->>Bus: emit("stt:listening")
        loop ~250 ms acumulados por chunk
            Mic->>Whisper: chunk PCM Int16 LE @ 16 kHz (WS binario)
        end
        loop cada partial_interval_ms
            Whisper-->>Client: { type:"partial", text }
            Client->>Bus: emit("stt:partial", { text })
        end
        User->>Mic: keyup(Space) → stop
        Client->>Whisper: { type:"stop" }
        Whisper-->>Client: { type:"transcribed", text, isFinal:true }
        Client->>Bus: emit("stt:transcribed", { text, isFinal:true })
        Client->>Bus: emit("user:message", { text })
    end

    Bus->>Router: deliver
    Bus->>Mem: deliver (registra mensaje user)

    Router->>LLM: route() → local | cloud
    LLM->>Mem: pide contexto reciente
    Mem-->>LLM: contexto
    LLM->>Bus: emit("llm:responded", { text, emotion })

    Bus->>Client: deliver (orbe cambia de brillo, subtítulos)
    Bus->>Avatar: deliver (mismo evento → expresión)
    Bus->>Mem: deliver (registra respuesta assistant)

    LLM->>TTS: tts.synthesize(text, emotion)
    TTS-->>LLM: { audio: Buffer, mimeType }
    Note over TTS: TtsWithFallback recorre la cadena configurada<br/>(por defecto ElevenLabs y SystemTTS; con Gemini activada, Gemini primero)
    LLM->>Bus: emit("tts:audio", { url, audioId, mimeType })
    Bus->>Client: deliver
    Client->>TTS: GET /audio/&lt;id&gt;.&lt;ext&gt;
    TTS-->>Client: bytes
    Client->>Speaker: HTMLAudioElement.play()
    Client->>Bus: emit("tts:audio-started", { audioId })
    Note over LLM: log: latencia hasta el primer audio<br/>(ver docs/latencia-base.md)
    Avatar->>Speaker: lip sync sincronizado
    Speaker->>User: voz + animación
    Client->>Bus: emit("tts:audio-ended", { audioId })
```

**Notas del flujo:**

- El **cliente es el origen** del evento `user:message` (tanto si el
  input es texto como si es voz transcrita).
- Un mismo evento (`llm:responded`) tiene **varios suscriptores**: el
  cliente actualiza UI, el TTS lo convierte en audio, el Avatar/Orbe
  lo usa para expresión emocional, la Memoria lo persiste. Ninguno
  sabe de los otros — solo ven el bus.
- El `HybridRouter` decide si responde el LLM local (rápido, gratis) o
  el cloud (mejor calidad) según la complejidad estimada del mensaje.
- La memoria se inserta en dos puntos: lee contexto para el LLM, escribe
  cada turno de la conversación.

### Turnos con identidad e iniciativa

Cada `user:message` abre un turno que pasa por una cola única
(`packages/core-host/src/pipeline/turn-queue.ts`): se atiende uno a la vez,
los del dueño primero, y cada uno se anuncia con `turn:accepted` al entrar y
con `turn:ended` al acabar. El mensaje del dueño se guarda al empezar su
turno, así que el segundo de dos mensajes seguidos ve la respuesta del
primero. Si llega otro mensaje mientras un turno espera un permiso, el permiso
se da por rechazado. Los eventos que produce un turno (`router:routed`,
`tool:reported`, `llm:responded`, `llm:failed`, `tts:audio`,
`turn:measured`) llevan su `turnId`, y la respuesta y la medición dicen además
quién lo empezó. Un turno que falla no contesta ni habla: salen `llm:failed`
por cada modelo y `turn:ended` con `failed`, y contarlo es del cliente. Por la
misma cola pasan los avisos del sistema (`system-notice.ts`): textos que arma
el código, sin modelo, como el reporte hablado de self-dev. También pasa
`tts:repeat` (`voice-repeat.ts`), con el que el dueño vuelve a oír algo que
Shiro ya dijo: solo si consta en la memoria del ámbito en que lo pide. Un turno
se puede parar con `turn:cancel`, esté en la cola o en marcha: corta la llamada
al modelo, retira su permiso pendiente y no saca la voz. La voz de un turno
tampoco sale si el dueño manda otro mensaje mientras ese turno está en marcha.

Cada turno que llega al modelo lleva además, al final de su contexto, la
fecha y la hora locales y cuánto hace del último mensaje del dueño
(`packages/core-host/src/pipeline/moment-context.ts`): son datos que monta el
servidor, no parte del prompt del personaje. Y el cliente cuenta de sí mismo,
con `presence:reported`, si su ventana está a la vista, si tiene la voz
silenciada y si hay un mensaje a medias (un sí o un no, nunca el texto); el
servidor guarda lo último que oyó
(`packages/core-host/src/presence/presence-tracker.ts`) y todavía no lo usa.

El servidor lleva también la cuenta de lo que gasta. Cada llamada a un modelo
o a la voz dice lo que consumió; un medidor
(`packages/core-host/src/usage/usage-meter.ts`) lo pasa a dólares con la tabla
de precios de la configuración (`usage.prices`) y lo anota por mes y por
origen (dueño, Shiro o sistema) en una tabla propia del SQLite de la memoria
local (`packages/core/src/usage/usage-ledger.ts`). Al conectar un cliente y
tras cada turno con gasto sale `usage:reported`, con lo gastado por origen y
el tope mensual de los turnos propios (`initiative.monthly_cap_usd`); el
escritorio lo enseña en la cabecera.

Shiro puede además abrir un turno sin que le escriban: el **turno propio**
(`packages/core-host/src/initiative/own-turn.ts`). Antes de abrirlo comprueba,
por este orden, que el regulador admite ese tipo de disparo, que los turnos
propios no llegaron a su tope del mes (si no se sabe cuánto llevan gastado,
tampoco se abre), que hay algún cliente conectado y que la cola está vacía.
El turno pasa por la misma cola, con `origin: 'shiro'` y su disparo. No pasa
por el router (el modelo lo fija `initiative.voice`), no lleva herramientas,
puede callar y falla en silencio; y se descarta si llega cualquier otra cosa
antes de entregar el texto. Lo que dice sale en `llm:responded` y se guarda
en la memoria con su origen y su disparo; el modelo lo ve después como
«Shiro (por su cuenta)» y el escritorio lo etiqueta «por su cuenta». El regulador
(`regulator.ts`, en la misma carpeta) traduce el nivel (`off`, `low`, `normal`
o `high`) y el ajuste fino de la configuración a los tipos de disparo que
pasan y al intervalo mínimo entre intentos. El nivel se elige en Sistema con
`initiative:set`, se guarda en una tabla propia del SQLite de la memoria local
(`packages/core/src/initiative/initiative-store.ts`) y el servidor lo anuncia
con `initiative:changed`. Por defecto está apagada.

Al turno propio lo llaman los **disparos** (`triggers.ts`, en la misma
carpeta), que el arranque mira cada cinco segundos: el saludo (una vez por
arranque del servidor, o tras un rato largo sin ningún cliente), la vuelta (la
ventana vuelve a verse tras un rato sin verse o sin conexión) y el silencio
(pasa el intervalo del regulador sin ningún turno, de quien sea). Desde IN-9
mira también tres propuestas: opinar (la conversación lleva diez minutos
parada desde que Shiro contestó al dueño), el descanso (el dueño lleva dos
horas seguidas delante) y la mejora propia (en la última hora han fallado
tres turnos del dueño; se cuentan por el evento `llm:failed`). Si coinciden varios,
sale uno por vuelta. Cada disparo pasa
por el **intento espontáneo** (`spontaneous.ts`), que sigue los tres pasos del
§5 del ADR:

1. **Las reglas**, sin modelo y sin coste: el regulador, el tope y la cola,
   como en el turno propio, y además (`spontaneous-rules.ts`) que el dueño
   esté delante y sin un mensaje a medias, que no suene ya una voz ni esté
   silenciada, que no lleve tres turnos espontáneos seguidos sin respuesta y
   que haya pasado el intervalo mínimo desde el último intento (se duplica
   con cada uno sin respuesta). Si suena una voz lo sabe
   `packages/core-host/src/presence/voice-activity.ts`, por los eventos de
   voz del bus.
2. **El juicio barato**, para el silencio, para opinar y para cualquier
   ocasión en la que se vaya a sacar un apunte (`judge.ts`): una pregunta de sí o no al modelo
   que diga `initiative.judge`, con un tiempo límite. Ante la duda, no. Su
   gasto se anota a nombre de Shiro.
3. **El turno propio**, que todavía puede callar.

Las cuentas del intervalo y de los comentarios sin respuesta se guardan en la
tabla `initiative_pacing` del mismo SQLite. Lo que no puede decirse en el
momento se descarta: lo espontáneo no deja pendientes, salvo un apunte, que
sigue abierto en su tabla. El descanso y la mejora propia tampoco se guardan:
se vuelven a mirar en cada vuelta mientras su motivo siga en pie.

Los **disparos de la memoria** (`date` y `topic`, ADR 0037 §5) no tienen
reloj propio. En cada ocasión, el intento pregunta antes a
`notes/note-raiser.ts` si hay un apunte al que le toca (`notes/due-notes.ts`):
una fecha, en su día y en los dos siguientes; un tema, cuando llega su «no
antes del» o, si no lo lleva, tras 12 horas sin cambios, siempre que se haya
sacado menos de dos veces y no en los últimos tres días. Van primero las fechas y, a igualdad, lo más importante
y lo más antiguo. Si lo hay:

- El juicio recibe el apunte y pregunta si sigue viniendo a cuento. Con un
  «sí», el turno propio se abre por el apunte: su disparo es el del apunte, no
  el de la ocasión; el regulador tiene que admitir los dos, y el contexto
  lleva solo ese apunte.
- Un «no», o un turno que acaba callando, aplaza el apunte un día (clave
  `notes_deferrals` de la tabla `meta`) y la ocasión se gasta.
- Si el juicio no contesta, el apunte no se aplaza y la ocasión sigue como si
  no lo hubiera: el saludo y la vuelta abren su turno de siempre y el
  silencio no abre nada.
- Cuando el turno entrega su texto, el apunte queda anotado como sacado
  (`raise_count` y `raised_at`) y el servidor anuncia la lista otra vez.

Los **encargos** son otra cosa: los pidió el dueño, así que se dicen en
cualquier nivel de iniciativa, también con ella apagada, y no pasan por el
regulador ni por el intento espontáneo. Hoy son los recordatorios y los
temporizadores (§6 del ADR):

- **Se crean con herramientas.** `reminders:create`, `reminders:list` y
  `reminders:cancel` (`packages/core/src/modules/tools/reminders/`), las tres
  sin ventana de permiso. Solo las recibe un turno del dueño que va a la nube;
  el filtro de palabras del router manda allí los mensajes que nombran uno
  («recuérdame», «temporizador», «alarma»…).
- **Se guardan en la tabla `reminders`** del SQLite de la memoria local
  (`packages/core/src/initiative/reminder-store.ts`). «Pendiente» es un estado
  de esa tabla. Vaciar la memoria borra también los del periodo.
- **El ejecutor** (`reminder-runner.ts`, en `packages/core-host/src/initiative/`)
  se mira en la misma vuelta de cinco segundos que los disparos y antes que
  ellos. Lo que vence se dice si hay algún cliente y la cola, la voz y el
  mensaje a medias lo permiten; sin cliente pasa a pendientes. Los pendientes
  se dicen cuando el dueño llega, y lo que se dijo sin nadie delante se repite
  una vez.
- **El turno de avisos** (`reminder-turn.ts`) lleva el disparo `reminder`, no
  tiene herramientas y no puede callar: si el modelo falla o se salta un
  aviso, sale el texto fijo; con el tope de gasto alcanzado no llama al modelo
  y usa la voz del sistema, si está.
- **Avisar por otra vía** (nota de SE-2 en el ADR). Si el texto sale sin nadie
  delante, el ejecutor pide un aviso a `notice-router.ts`
  (`packages/core-host/src/notices/`) con la importancia más alta de lo dicho.
  Este mira el bloque `notices:` de la configuración (por vía: si está
  encendida, la importancia mínima y si lleva el texto) y emite
  `notice:raised`, uno por vía; con un modo público puesto, ninguno. La única
  vía es `desktop`. La app (`packages/desktop/src/notices/`) valida el evento y
  lo enseña como notificación del sistema con la API web `Notification`, si el
  dueño lo activó en esa copia (Sistema → Módulos y ajustes → Avisos, apagado de partida).

Con esto están hechos los pasos que cumplen el
[ADR 0036](adr/0036-turnos-propios-e-iniciativa.md) (IN-1 a IN-6 y, con su
nota, SE-2; IN-5, IN-6 y SE-2 sin probar con la app real). El detalle está en el
[plan de mejora](plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

### Sentidos: hechos de fuera de la app

Un **sentido** es una fuente de fuera de la app de la que el servidor lee
hechos ([ADR 0038](adr/0038-sentidos-fuentes-de-hechos.md)). Vienen apagados
y se encienden en el bloque `senses:` de la configuración, que se valida
entero al arrancar. El primero es el del equipo (paso SE-1); los de la
música y de Discord llegan con SE-3, y el de OBS, el primero público, con
D-1.

- **El contrato** es `ISense` (`packages/core/src/interfaces/ISense.ts`): un
  nombre, de dónde lee (`local` o `network`), su ámbito, qué hechos da y cómo
  se le pregunta. Un hecho es un valor sencillo con nombre (`SenseFacts`).
- **El servidor pregunta; el sentido no emite.** `sense-hub.ts`
  (`packages/core-host/src/senses/`) pregunta a cada sentido con su cadencia
  (cinco segundos como muy seguido para uno local), guarda solo la última
  lectura y lleva su estado: `unknown` hasta la primera respuesta, `ok`, o
  `failing` si no arranca o deja de contestar. Quien necesita un hecho se lo
  pregunta a ese objeto. No viaja por el bus, así que un cliente no puede
  falsearlo.
- **El sentido del equipo**
  (`packages/core/src/modules/senses/computer-sense.ts`, en la entrada de
  Node) da el programa que hay delante, su clase y los minutos sin tocar el
  teclado ni el ratón. El ejecutable lo cambia por el nombre de la tabla
  `programs` del dueño, y no sale de ahí. Lee Windows con llamadas nativas
  (`windows-computer-reader.ts`, con `koffi`, una dependencia opcional que se
  carga al arrancar el sentido). `sense-registry.ts` crea los sentidos
  encendidos a partir de la configuración.
- **Los sentidos de la música y de Discord** (`music-sense.ts` y
  `discord-sense.ts`, en la misma carpeta) leen del audio de Windows qué
  programas suenan y cuáles tienen un micrófono abierto
  (`windows-audio-reader.ts`, llamadas de COM con `koffi`). El primero dice
  si suena música y en qué reproductor de la tabla `players` del dueño; el
  segundo, si el dueño está en una llamada. De la salida miran solo el
  nivel de cada programa, y de la entrada, solo quién la tiene abierta. No
  salen a la red y, de partida, preguntan cada diez segundos.
- **El sentido de OBS** (`obs-sense.ts`, en la misma carpeta) es el primero
  de ámbito público ([ADR 0039](adr/0039-directos-shiro-en-publico.md) §2):
  dice si el dueño emite, qué escena se ve, con el nombre de su tabla
  `scenes`, y si la fuente de la voz de Shiro está silenciada. Le pregunta
  al servidor WebSocket que OBS trae de serie, solo en el equipo del dueño
  (`packages/core-host/src/live/obs-reader.ts`, con el `ws` del servidor),
  cada cinco segundos de partida y sin mandarle órdenes. OBS cerrado no es
  un fallo: es «no emite». Al contexto de un turno van solo que emite y la
  escena; lo de la voz silenciada se queda en la app.
- **Lo que hace el servidor con ello** (`bootstrap.ts`):
  - la presencia lo lee (`computer-signals.ts`): un rato sin tocar el equipo
    quita el «delante», salvo con un mensaje reciente del dueño o con un
    programa de llamada, vídeo o juego delante;
  - con una llamada delante, lo espontáneo calla (razón `call`); los
    recordatorios se dicen igual;
  - una llamada de Discord cuenta igual, esté Discord delante o no
    (`discord-signals.ts`): lo espontáneo calla y no tocar el equipo no
    quita el «delante»;
  - los turnos privados del dueño, los que empieza Shiro (también el de
    recordatorios) y el juicio barato llevan una línea con lo que hay delante
    (`sense-context.ts`), y otra si suena música o hay una llamada de
    Discord, salvo con `in_context: false`;
  - y `wire-senses.ts` cuenta el estado a los clientes con `sense:changed`:
    al cambiar, al conectarse uno y al poner o quitar un modo público.
- **Lo privado, nunca en público.** Con un modo público puesto, ningún turno
  lleva la línea de un sentido privado y su `sense:changed` viaja sin datos.
  Al ponerlo se anuncia lo primero, antes de cortar los turnos privados. Lo
  de un sentido público sí entra en los turnos públicos, por un camino
  aparte (`createPublicSenseLines`), y viaja con sus datos.
- **La app solo enseña** (Sistema → Módulos y ajustes → Sentidos): no enciende ni apaga nada
  mientras el bus no tenga token.
- **No añade disparos.** Cambia cuándo calla Shiro, cuándo da al dueño por
  ausente (y con ello el saludo de vuelta y el descanso) y qué sabe el
  modelo; la tabla de disparos no gana filas.

Fuera de Windows, o con el binario instalado, que todavía no lleva la
librería nativa, un sentido de los que leen de Windows queda en `failing` y
todo sigue como sin él. SE-1 y SE-3 están sin probar con la app real, y el
sentido de OBS, con un OBS de verdad.

### Directos: Shiro en público

Los directos ([ADR 0039](adr/0039-directos-shiro-en-publico.md)) son el
ámbito público de la memoria más lo que Shiro sabe y hace de un directo. Con
el paso D-1 solo mira: sabe por el sentido de OBS si el dueño emite y cuenta
los mensajes del chat. Todo viene apagado y se enciende en el archivo.

- **El contrato del canal** es `IPublicChannel`
  (`packages/core/src/interfaces/IPublicChannel.ts`): por donde entra y
  sale el chat. En D-1 solo tiene `start`, `status` y `stop`, y su estado
  dice cómo va y cuántos mensajes llegaron en el último minuto. Corre en el
  servidor, como los sentidos, y no conoce el bus, el modelo ni la memoria.
  Una batería común (`tests/helpers/channel-contract.ts`, en
  `packages/core-host`) comprueba el contrato en cada implementación.
- **El canal de Twitch** (`packages/core-host/src/live/twitch-channel.ts`)
  se suscribe por EventSub, con un WebSocket hacia Twitch, a los mensajes
  del chat del canal del dueño. De cada mensaje guarda durante un minuto su
  identificador y la hora de llegada, para contarlos; no guarda su texto
  ni quién lo escribe. Si la conexión se corta, vuelve a conectar él.
- **Los permisos de Twitch** son de una cuenta propia de Shiro. El alta va
  por terminal (`twitch-login.ts`, con `npm run twitch:login`), por el flujo
  de dispositivo de Twitch y pidiendo solo leer el chat. El permiso queda en
  `twitch-tokens.json`, junto a `secrets.env`, y `twitch-auth.ts` lo
  renueva antes de que caduque. No viaja por el bus ni va a la copia de
  seguridad.
- **El arranque** (`wire-live.ts`) crea el canal si `live.enabled` y
  `live.twitch.enabled` están encendidos (`live-config.ts`, en el núcleo),
  lo arranca solo mientras hay un modo público puesto y cuenta a los
  clientes cómo va con `live:changed`: al cambiar y al conectarse uno. El
  servidor no escucha ese evento.
- **La app solo enseña**: Sistema → Módulos y ajustes → Directo, y un aviso en la cabecera si OBS
  emite sin un modo público puesto.

En D-1 ningún texto del chat se guarda ni llega a un modelo, al bus, a la
memoria o al registro. Está sin probar con un OBS ni con un Twitch de
verdad. La ventana del chat, el filtro, la voz en público y las manos llegan
de D-2 en adelante.

## TTS: cadena configurable (Gemini, ElevenLabs, SystemTTS), audio HTTP efímero

La salida de voz (ver [ADR 0020](adr/0020-tts-elevenlabs-systemtts-fallback-y-multidevice-diferido.md) y [ADR 0034](adr/0034-tts-gemini-voz-disenada.md)) se reparte así. El diagrama muestra la cadena de tres que se obtiene al activar Gemini; por defecto `tts.active` es `ElevenLabsTTS` y la cadena es ElevenLabs → SystemTTS:

```mermaid
graph LR
    subgraph "core-host (Node)"
        Pipe[conversation-flow]
        Chain[TtsWithFallback]
        Gem[GeminiTTS<br/>opcional, primero]
        EL[ElevenLabsTTS<br/>primary hoy]
        Sys[SystemTTS<br/>fallback]
        Cache[(AudioCache<br/>TTL 60s)]
        Route[GET /audio/&lt;id&gt;.&lt;ext&gt;<br/>HTTP route]
    end

    subgraph "Cliente desktop"
        Hook[useTtsPlayback]
        Audio[HTMLAudioElement]
    end

    Pipe -->|llm:responded → tts.synthesize| Chain
    Chain -->|primero, si está activa| Gem
    Chain -->|si falla| EL
    Chain -->|si falla| Sys
    Gem -.HTTPS.-> Goog[(Gemini API)]
    EL -.HTTPS.-> EL11[(ElevenLabs API)]
    Sys -.child_process.-> SO[say.js → SAPI / NSSpeech / festival]
    Chain -->|Buffer + mimeType| Cache
    Cache -->|audioId + relativeUrl| Pipe
    Pipe -->|tts:audio { url, audioId, mimeType }| Hook
    Hook -->|GET| Route
    Route -->|bytes| Audio
    Audio -->|ended| Hook
    Hook -->|tts:audio-ended| Pipe

    style Chain fill:#4a9eff,stroke:#333,color:#fff
    style Cache fill:#f4b400,stroke:#333,color:#fff
    style Hook fill:#4a9eff,stroke:#333,color:#fff
```

- **Cadena `TtsWithFallback`**: el pipeline ve un solo `ITTSModule`. Por dentro recorre, en orden, los eslabones de la configuración. Por defecto son `ElevenLabsTTS` (primary) y `SystemTTS` (voz del SO); con Gemini activada, `GeminiTTS` → `ElevenLabsTTS` → `SystemTTS`. Si un eslabón lanza (sin clave, sin internet, cuota, 401, 5xx, tiempo agotado), prueba el siguiente, con un aviso en el log por turno. `SystemTTS` va siempre al final. Solo cuando todos fallan, el server emite `tts:audio-ended` directo para desbloquear al cliente.
- **Cadena desde la configuración** (ADR 0034 §3): en `modules.config.yaml`, `tts.active` es el primer eslabón y usa `tts.config`; `tts.fallback_chain` lista los respaldos y cada uno toma su configuración de `tts.providers[<nombre>]` (o sus valores por defecto). Un nombre no registrado o repetido detiene el arranque con un mensaje legible. La cadena de tres está como ejemplo comentado en el propio YAML.
- **In-process en core-host**, no microservicio aparte. ElevenLabs es API REST trivial — encapsularlo en Docker es overkill. La asimetría con Whisper (que sí es microservicio) refleja la realidad: **cloud APIs in-process, motores locales pesados en microservicio**. Si llega una voz sintética local (UTAU), cuando haya una GPU con más VRAM, esa sí será microservicio.
- **Audio HTTP efímero**: el server cachea el buffer con un `audioId` único (TTL 60s) y expone `GET /audio/<audioId>.<ext>`. El bus solo lleva la URL (`tts:audio { url, audioId, mimeType }`) — bytes binarios no caben naturalmente en el wire-schema JSON, y servir por HTTP permite que solo los clientes que reproducen hagan el fetch. Esa `url` es la ruta (`/audio/<id>.<ext>`), sin servidor ni puerto: cada cliente la resuelve contra el origen de su conexión al bus y no reproduce nada que no sea un audio de ese servidor (nota del 2026-11-19 en el ADR 0020).
- **Reproducción en el cliente**: `useTtsPlayback(bus)` crea un `HTMLAudioElement`, hace `fetch(url)`, reproduce, y emite `tts:audio-ended` al `ended` (o al `error`). El **`speaking: true`** del reducer se mantiene hasta entonces.
- **Cancelable mid-speech**: el cliente emite `tts:cancel { audioId }` cuando el usuario interrumpe (PTT o tipeo durante speaking). El server invalida el `audioId` en el cache (cualquier fetch posterior recibe 410). El cliente que estaba reproduciendo hace `audio.pause(); audio.src = ''`.
- **Mute por cliente**: `useTtsPlayback` persiste la preferencia en `localStorage` (`shiro:tts:muted`). Cuando `muted=true`, el cliente sigue emitiendo `tts:audio-ended` (para desbloquear el reducer) pero no reproduce. Hoy todos los clientes conectados reproducen `tts:audio` salvo los que tengan el mute; el enrutado al cliente de origen lo decide el `OutputRouter` de ADR 0026 §6, sin implementar.

### Mapeo emoción → `stability` / `style`

`ElevenLabsTTS` lee `character.emotions[emotion].tts_stability` del YAML del personaje y lo usa como `voice_settings.stability` por turno. El resto de `voice_settings` (`similarity_boost`, `style`, `use_speaker_boost`) son constantes desde `config/modules.config.yaml`. Si la emoción no está mapeada o no hay character, cae a `default_stability` (0.75).

`GeminiTTS` lee `character.emotions[emotion].tts_style`, una frase de estilo en inglés, y la envía como `speech_metadata.style`; si falta, no envía estilo. Cada emoción lleva así un parámetro por proveedor (`tts_stability` para ElevenLabs, `tts_style` para Gemini).

`SystemTTS` **ignora** la emoción con un debug log — `say.js` no expone parámetros emocionales y forzarlos vía pitch manual no compensa la complejidad.

### Quirks importantes

- **`GEMINI_API_KEY` server-side**: como la de ElevenLabs, vive solo en `process.env` del `core-host` (en el modo empaquetado se guarda desde Sistema → Claves en `secrets.env`). Sin ella, `GeminiTTS` falla en cada turno y la cadena sigue con el siguiente eslabón. El informe de salud lleva solo su presencia.
- **Contador mensual de `GeminiTTS`**: suma los segundos sintetizados, guarda el total del mes (hora local) en `data/tts-usage.json`, dentro del directorio de trabajo del `core-host`, y avisa en el log al pasar `monthly_warn_seconds` (por defecto 6000). Solo ve el uso de este proceso: la alerta de presupuesto de Google es la que manda.
- **Aviso de caducidad de la voz de Gemini** (ADR 0034 §5): si `GeminiTTS` está en la cadena, el arranque consulta una vez, en segundo plano, la voz configurada y avisa en el log si caduca en menos de 30 días, ya caducó o no existe. El resultado viaja en el campo `geminiVoice` del informe `system:health`. La voz caduca al año; según lo observado, usarla renueva la fecha, pero Google no lo documenta. La receta y el script para recrearla (`npm run voices`) están en el repo.
- **Aviso de copia de seguridad atrasada** (P-11a): `npm run backup` anota cada copia en `last-backup.json`, al lado de `memory.db`. El arranque avisa en el log si no hay ninguna o si la última tiene 14 días o más, y la fecha viaja en el campo `lastBackup` del informe `system:health`. Con ese campo y la misma regla (`backupAge`, en core), la app lo dice en la zona de actividad.
- **`ELEVENLABS_API_KEY` server-side**: vive solo en `process.env` del `core-host`. Sin ella, ElevenLabsTTS arranca con un `WARN` (no aborta) y todos los turnos caen al fallback.
- **El bootstrap solo crea el AudioCache si `simulationSpeed !== 0`** — `simulationSpeed === 0` es la señal de "modo test" y mantiene el simulador legacy de `tts:audio-ended` para tests que no levantan red real.
- **Sin auth en `GET /audio/`**: V1 local-only. CORS acotado: `403` a un `Origin` ajeno y eco exacto del permitido (ADR 0027, 2a); nunca `*`. Cuando llegue multi-device público, habrá que firmar/limitar las URLs.
- **WAV de SystemTTS son ~50-200 KB** para frases cortas — manejable en memoria sin streaming. Si el contenido crece, habrá que stream-pipe el archivo.

## Packaging Tauri: binario, sidecar y updater

El hito de packaging (ver [ADR 0024](adr/0024-packaging-tauri-windows-sidecar.md)) envuelve todo en un binario nativo que el usuario instala y abre con doble click. La pieza clave es que **el `core-host` no desaparece** al empaquetar: viaja como **sidecar** que el shell de Tauri lanza y mata.

```mermaid
graph TD
    subgraph "Binario Tauri (proyecto-shiro-desktop.exe)"
        Shell[Shell Rust<br/>tray · close-to-tray · single-instance]
        WebView[WebView2<br/>cliente Vite+React build]
    end

    subgraph "Sidecar (core-host.exe — ncc+pkg)"
        Host[core-host<br/>EventBus + módulos]
        Sqlite[(better_sqlite3.node<br/>nativeBinding)]
        Secrets[(secrets.env<br/>en app_local_data_dir)]
    end

    subgraph "Servicios externos (NO bundleados)"
        Ollama[Ollama :11434]
        Letta[Letta :8283]
        Whisper[Whisper :8765]
    end

    Shell -->|spawn / kill| Host
    WebView <-->|WebSocket :9876| Host
    WebView -.->|plugin-updater| GH[(GitHub Releases<br/>latest.json firmado ed25519)]
    Host --> Sqlite
    Host --> Secrets
    Host --> Ollama
    Host --> Letta
    Host --> Whisper

    style Shell fill:#4a9eff,stroke:#333,color:#fff
    style Host fill:#f4b400,stroke:#333,color:#fff
```

- **Solo Windows x64 en V1** (ADR 0024 §1): no hay Mac para desarrollar (firma/notarización de Apple) y Linux queda sin testing. El código es OS-agnóstico; el _build oficial_ es Windows. Targets `.msi` + `.nsis`.
- **Sidecar `core-host`** (§2): `@vercel/ncc` bundlea el JS a uno solo, `@yao-pkg/pkg` lo vuelve `.exe`, y el `better_sqlite3.node` se copia al lado (módulo nativo, cargado por `nativeBinding`). Tauri lo declara en `externalBin` y lo spawnea desde Rust en `setup` (no desde el webview, así no hace falta conceder `shell:allow-execute` en la ACL). Al salir de verdad (`RunEvent::Exit`) lo mata para no dejar el `:9876` huérfano.
  - **cwd = `app_local_data_dir`**: el config usa `db_path: ./data/memory.db` _relativo_; fijando el cwd a `%LOCALAPPDATA%\com.pipelol.proyecto-shiro`, el WAL (y con él el `agent_id` de Letta) cae siempre en el mismo sitio escribible. Sin esto, cada arranque resolvía un `memory.db` distinto y provisionaba un agente nuevo → la memoria no continuaba.
  - **Best-effort**: si faltan los recursos del sidecar (modo dev sin `build:sidecar`), Rust loguea y sigue — el dev corre el `core-host` a mano. Y si el `:9876` ya está ocupado, el sidecar que llega tarde se aparta con código 0 en vez de crashear.
- **Salud y claves en Sistema** (§6; el «setup wizard» del ADR): el `core-host` chequea **server-side** Ollama/Letta/Whisper (evita CORS del webview) y la _presencia_ (nunca el valor) de las API keys, y emite `system:health`; el cliente lo renderiza. Las **keys se introducen desde la app** → el cliente emite `secrets:save` → el `core-host` escribe `secrets.env` (`mode 0600`) en su cwd; al arrancar, `loadSecretsEnv` las mete en `process.env` **sin pisar** un `.env` o env vars reales. Aplican en el siguiente arranque (los módulos LLM/TTS leen las keys al construirse).
- **Auto-updater** (§4): `tauri-plugin-updater` consulta un `latest.json` firmado con **ed25519** servido por **GitHub Releases**; el cliente (`useAppUpdater`) chequea al montar y, si hay versión nueva, ofrece descargar+reiniciar (`tauri-plugin-process`). Un check fallido (404 sin release aún, sin red) resuelve en silencio — el aviso de error queda solo para fallos de instalación. El aviso va en la zona de actividad, al pie del hilo. La clave privada vive únicamente como secret de CI (`TAURI_SIGNING_PRIVATE_KEY`); el workflow `release.yml` (disparado por tag `v*.*.*`) construye, firma y publica el release con sus artefactos. Hasta hoy nunca ha servido una actualización: el único release (v0.1.0) sigue en borrador.
- **State del chat en el root**: el `CompanionProvider` monta el reducer del companion **una vez** por encima del switch de pantallas, así la conversación sobrevive a cambiar de pantalla y la suscripción a `memory:snapshot` está siempre viva para rehidratar al reconectar/recargar.
- **Aplazado**: el **modo overlay** (ventana flotante always-on-top transparente estilo VTuber, §3), por decisión del dueño, y los iconos de branding definitivos.

## Avatar Live2D: render en cliente + lip-sync

El avatar (ver [ADR 0021](adr/0021-avatar-live2d-pixi-display-fallback-orbe.md)) reparte responsabilidades igual que el resto: la **lógica vive server-side** (`Live2DAvatar` en el core resuelve emoción → expresión desde el character YAML) y el **render vive en el cliente** con PixiJS.

```mermaid
graph LR
    subgraph "core-host (Node)"
        AvMod[Live2DAvatar<br/>resuelve emoción→expresión]
    end
    subgraph "Cliente desktop"
        AvComp[Avatar.tsx<br/>prueba los candidatos en orden]
        Canvas[Live2DCanvas<br/>PIXI.Application + modelo]
        Layers[LayersCanvas<br/>chibi por capas en canvas 2D]
        LipSync[useLipSync<br/>Web Audio → ParamMouthOpenY]
        Tts[useTtsPlayback<br/>HTMLAudioElement]
        Core[(live2dcubismcore.js<br/>Core 4.2.2 — manual, gitignored)]
        Model[(Hiyori .moc3 — manual)]
    end

    AvComp -->|1º: core + modelo OK| Canvas
    AvComp -->|2º: manifiesto válido| Layers
    AvComp -->|ninguno disponible| Orb[Orb SVG fallback]
    Canvas --> Core
    Canvas --> Model
    Tts -->|audioElement| LipSync
    LipSync -->|setMouthOpen| Canvas
    LipSync -->|setMouthOpen| Layers

    style Canvas fill:#4a9eff,stroke:#333,color:#fff
    style LipSync fill:#f4b400,stroke:#333,color:#fff
```

- **Librería**: `pixi-live2d-display-lipsyncpatch` (fork) sobre **PixiJS v7**. El Cubism Core debe ser **4.2.2** (SDK for Web 4) — el del SDK 5 (Core 6.0.1) crashea el renderer (`doDrawModel`). Core y modelo son propietarios, gitignored, descarga manual.
- **Fallback automático al orbe**: `<Avatar>` verifica que el modelo es alcanzable (HEAD) y que el Cubism Core cargó; si algo falla, importa nada de PixiJS y renderiza el `<Orb>`. El import de `Live2DCanvas` es **diferido** (dynamic import) para que el bundle de pixi-live2d-display —que lanza a top-level si el Core no está— no tumbe a quien no tenga los assets.
- **Lip-sync** (ADR 0021 §5): `useTtsPlayback` expone el `HTMLAudioElement` (con `crossOrigin="anonymous"`); `useLipSync` lo conecta a un `AnalyserNode` y mapea la amplitud RMS a `ParamMouthOpenY` cada frame vía un callback `setMouthOpen` que `Live2DCanvas` implementa sobre el modelo. Cero coste de red, sincronización exacta. En mute no hay análisis (boca cerrada).
- **Idle off por default**: las motions idle de Hiyori tocan `ParamMouthOpenY` y compiten con el lip-sync. `autoUpdate` es siempre `true` (para aplicar el parámetro al mesh) y la idle se desactiva apuntando `idleMotionGroup` a un grupo inexistente. El modelo igual respira y parpadea.
- **Expresiones por emoción** ✅: la cara interpola parámetros faciales Cubism (`ParamMouthForm`, cejas, mejillas, ojos sonrientes) hacia la emoción de `llm:responded` (`useAvatarExpression` + `expression-map.ts`). Hiyori no trae `.exp3.json`, así que se usan parámetros directos; el seam para `model.expression()` con un modelo que sí los traiga queda listo. La _precisión_ de la emoción la pone el LLM (Qwen 3b clasifica mal; Claude/un modelo mayor mejor) — el avatar refleja fielmente la que recibe.
- **Motores intercambiables** ([ADR 0028](adr/0028-avatar-motores-y-manifiesto.md), paso AV-2 del [plan de mejora](plan-mejora-2026-11.md#vía-paralela-avatar-y-modelos)): `<Avatar>` recibe una lista ordenada de candidatos y monta el primero disponible. Cada motor aporta su comprobación, con 4 s de límite, y su código se importa solo si se va a usar. Hoy la lista es Live2D y, después, la **chibi por capas**; el orbe es el último recurso. Si un motor falla ya montado, se pasa al siguiente.
- **Motor de capas** (`engines/layers/`): un `avatar.manifest.json` validado con zod describe las imágenes y las expresiones; el cargador las trae todas o ninguna, sin salir de la carpeta del modelo; el reproductor las dibuja en un canvas 2D (expresiones con fundido, boca por umbrales con el mismo `useLipSync`, parpadeo, mirada y brillo) a 30 fps como mucho. Los recursos del modelo no se versionan. Prototipo en [`design/chibi-prototype/`](design/chibi-prototype/README.md).

## STT: microservicio Whisper + push-to-talk

La entrada de voz (ver [ADR 0019](adr/0019-stt-faster-whisper-microservicio-python.md)) se reparte en tres piezas:

```mermaid
graph LR
    subgraph "Cliente desktop"
        Mic[Micrófono]
        Worklet[pcm-capture-processor<br/>AudioWorklet]
        Hook[useMicrophonePTT<br/>React hook]
        WSC[WhisperSttClient]
    end

    subgraph "Microservicio Python (Docker)"
        FastAPI[FastAPI<br/>/health, /transcribe, /stt]
        Transcriber[Transcriber<br/>faster-whisper]
        Model[(small / large-v3<br/>CUDA / CPU)]
    end

    subgraph "core-host (Node)"
        Boot[bootstrap.ts<br/>WhisperSTT.ping]
    end

    Mic -->|Float32 @ 48 kHz| Worklet
    Worklet -->|PCM Int16 LE @ 16 kHz<br/>chunks ~250 ms| Hook
    Hook --> WSC
    WSC -->|WS binario + JSON| FastAPI
    FastAPI --> Transcriber
    Transcriber --> Model

    Boot -.GET /health.-> FastAPI

    style FastAPI fill:#4a9eff,stroke:#333,color:#fff
    style Worklet fill:#f4b400,stroke:#333,color:#fff
```

- **Captura** vive en el cliente desktop, no en el core-host. `pcm-capture-processor.js` corre en el AudioWorklet thread, convierte Float32 a Int16 LE y decima al sample rate objetivo si el browser no respeta `sampleRate: 16000` al crear el `AudioContext`. El hook `useMicrophonePTT` enlaza `MediaStream` → AudioWorklet → WebSocket.
- **Microservicio Python** (`services/whisper/`) corre como contenedor Docker de larga vida, expone `GET /health`, `POST /transcribe` (batch) y `WS /stt` (streaming). Modelo `small` por defecto sobre CUDA con `int8`; se cambia a `large-v3` con `int8_float16` cuando hay Tensor Cores (RTX 2060+).
- **`WhisperSTT` en el core** es **solo** healthcheck + batch para tests/CLI. El bootstrap del core-host hace `ping()` no bloqueante al arrancar y avisa por `warn` si el micro no responde — el chat textual sigue funcionando sin él. El audio en vivo **nunca pasa por el core-host**.

### Protocolo del WebSocket `/stt`

Diseñado para que el **cliente desktop** lo consuma directamente (ver ADR 0019, decisión 3).

| Dirección      | Tipo de frame | Payload                                              | Cuándo                                       |
| -------------- | ------------- | ---------------------------------------------------- | -------------------------------------------- |
| Cliente→Server | binario       | PCM Int16 LE mono @ 16 kHz                           | Cada chunk de ~250 ms del worklet            |
| Cliente→Server | texto (JSON)  | `{"type":"stop"}`                                    | Al soltar Space / botón                      |
| Server→Cliente | texto (JSON)  | `{"type":"partial","text":"..."}`                    | Cada `partial_interval_ms` (default 2500 ms) |
| Server→Cliente | texto (JSON)  | `{"type":"transcribed","text":"...","isFinal":true}` | Después de `stop`. Cierra la conexión.       |
| Server→Cliente | texto (JSON)  | `{"type":"error","message":"..."}`                   | Cualquier fallo                              |

Una conexión = un turno. Tras `transcribed` el cliente cierra y abre otra para el siguiente PTT.

### Quirks importantes

- **`hotwords` no `initial_prompt`**: Whisper-small alucina el `initial_prompt` como output en chunks con perplejidad alta. `hotwords` (faster-whisper ≥1.1.0) sesga sin contaminar.
- **`device resuelto` no es trivial**: faster-whisper expone el device real en `WhisperModel._model.model.device`, no en el wrapper. El healthcheck lo lee de ahí.
- **GPU en Docker Desktop Windows**: requiere la sección `deploy.resources.reservations.devices: [{driver: nvidia, count: all, capabilities: [gpu]}]` en el compose **y** drivers GeForce recientes en el host. Sin esto el contenedor cae a CPU silenciosamente.
- **VRAM ajustada** (GTX 1650 4 GB): Whisper `small` + Ollama `qwen2.5:3b` + embeddings `mxbai-embed-large` cabe pero ajustado. La solución limpia es **sacar Whisper de la GPU** (`WHISPER_DEVICE=cpu` en `.env`) y dejar la VRAM para Ollama. Latencia STT × 2-4 pero todo funciona.

## Memoria: Letta canónico + WAL local

La memoria (ver [ADR 0017](adr/0017-memoria-persistente-local-y-letta.md) y
[ADR 0018](adr/0018-letta-sdk-oficial-embeddings-ollama.md)) la implementa el
`MemoryManager`, que cumple `IMemoryModule` y orquesta dos backends:

```mermaid
graph LR
    Pipe[conversation-flow] -->|save / getRecent / searchSemantic| MM[MemoryManager]
    MM -->|1 . save síncrono sub-ms + getRecent| WAL[(LocalMemory<br/>SQLite, registro local)]
    MM -->|2 . push inmediato + searchSemantic| Letta[LettaMemory<br/>SDK oficial]
    Letta -->|HTTP| Server[(Letta server<br/>Docker)]
    Server -->|embeddings| Ollama[Ollama<br/>mxbai-embed-large]
    WAL -.entradas pendientes.-> Drainer[drainer<br/>setInterval]
    Drainer -->|reintenta en orden| Letta
```

- **Escritura**: cada turno se persiste **primero** en el WAL local (SQLite,
  síncrono) y **luego** se empuja a Letta. Si Letta está caído, la entrada
  queda pendiente y el **drainer** la reenvía cuando vuelve. Cero turnos
  perdidos aunque Letta tartamudee.
- **Lectura**: el historial reciente (`getRecent`) sale de SQLite, que
  tiene todos los turnos, sincronizados o no, y funciona con Letta apagado. El
  recuerdo por parecido (`searchSemantic`) va a Letta; si Letta no está
  usable devuelve `[]` rápido y el turno sigue solo con lo reciente. El
  mensaje que se está contestando no entra en su propio contexto. Hay además
  una lectura con filtros (`query`: por rol, por periodo, a partir de una
  entrada y por origen), también de SQLite; la usa el repaso de los apuntes
  ([ADR 0037](adr/0037-memoria-con-tipos-y-ambitos.md) §7).
- **SQLite es el registro completo**, no un WAL que se vacía: los turnos no
  se borran solos. Su esquema lleva versión (`PRAGMA user_version`) y, si ya
  guarda turnos, se deja una copia antes de migrar. Ver la nota del
  2026-11-19 del ADR 0017. Desde la versión 2 trae además la tabla de apuntes
  (`notes`, [ADR 0037](adr/0037-memoria-con-tipos-y-ambitos.md)): la lleva
  `NoteStore`, que comparte la conexión de la memoria local, y vaciar la
  memoria borra turnos y apuntes en la misma operación.
- **Los apuntes los escribe el repaso** (`packages/core-host/src/notes/`,
  ADR 0037 §3), no el turno. `review-runner.ts` se mira en la vuelta de cinco
  segundos del servidor: con la cola vacía, diez minutos sin turnos y algún
  mensaje del dueño sin repasar, lee hasta 40 mensajes posteriores a su
  marca, pide los cambios a un modelo (`notes.reviewer`: `cloud`, `local` o
  `none`) sin el prompt del personaje y los aplica, ya validados, en la misma
  operación que la marca nueva. Un turno, un vaciado de memoria o un apunte
  borrado cortan la pasada, que se repite después. Con `cloud` la
  conversación sale hacia el proveedor del modelo, también con la iniciativa
  apagada, y el gasto cuenta para el tope de Shiro.
- **Dónde se usan.** Los turnos privados del dueño llevan hasta cinco apuntes
  abiertos en su contexto (`turn-notes.ts`). El servidor anuncia la lista a
  los clientes con `notes:reported`, al conectar y cuando cambia, y borra uno
  con `notes:delete` (`wire-notes.ts`); la app la enseña en Sistema → Módulos y ajustes → Apuntes.
  Shiro los saca también por su cuenta: son los disparos de la memoria del
  intento espontáneo, más arriba.
- **Dos almacenes** ([ADR 0037](adr/0037-memoria-con-tipos-y-ambitos.md) §6 a §10). El arranque monta dos `MemoryManager`: el privado y el público (`memory-public.db`, con su propio agente de Letta). Cada turno lleva un ámbito, que sella la cola al aceptarlo: es público si el dueño tiene puesto un modo de actividad marcado como público (`modules.memory.config.public.modes`; de partida, solo `streaming`). El turno no recibe un gestor sino una vista: la privada guarda en el privado y lee de los dos, con lo público rotulado; la pública solo conoce el público, y su turno no lleva apuntes ni herramientas. El modo lo lleva `packages/core-host/src/presence/activity-mode.ts`: se pide con `presence:set`, se guarda entre arranques y se anuncia con `presence:changed`, que dice el ámbito. Al poner un modo público se cortan antes los turnos privados; mientras dura, Shiro no empieza nada por su cuenta, los recordatorios esperan y la memoria no se vacía. `memory:snapshot` sale de la vista del ámbito vigente. `npm run backup` copia los dos archivos.
- **Letta** se usa como _archival store_ semántico (no invocamos su flujo de
  agente; el LLM es nuestro). Los embeddings son **locales vía Ollama**.
- **Auto-provisión**: si no hay `agent_id` configurado, el manager crea el
  agente Letta al arrancar (con los handles de Ollama) y persiste su id en el
  WAL local para sobrevivir reinicios.

## Tools agénticas: loop tool-use + aprobación

El hito **Agentic** (ver [ADR 0022](adr/0022-shiro-agentic-tools-fs-shell.md))
convierte a Shiro en agente: además de hablar, **lee/modifica archivos y
ejecuta comandos**. Un slot nuevo `tools:` en el orchestrator
(`IToolsRegistry` de `IToolModule`) registra las herramientas; cada una
declara un `permissionTier`:

- `auto` (`fs:read`, `fs:list`) → se ejecuta sin preguntar.
- `confirm` (`fs:write`, `fs:delete`, `shell:exec`) → pide aprobación humana.

```mermaid
sequenceDiagram
    participant Claude as AnthropicLLM<br/>generateWithTools
    participant Loop as tool-loop<br/>(executor + gate)
    participant Gate as ApprovalGate
    participant Client as Cliente<br/>(modal)
    participant Tool as IToolModule
    participant Mem as MemoryManager

    Claude->>Loop: tool_use { name, args }
    alt tier auto
        Loop->>Tool: execute(args)
    else tier confirm
        Loop->>Gate: requestApproval()
        Gate->>Client: tool:requires-approval
        Client-->>Gate: tool:approval { approved }
        alt aprobada
            Loop->>Tool: execute(args)
        else cancelada
            Note over Loop: no se ejecuta
        end
    end
    Loop->>Mem: save(turno role:'tool')
    Loop->>Client: tool:reported
    Loop-->>Claude: tool_result
    Claude->>Claude: ...sigue hasta el respond final
```

Piezas clave:

- **Loop tool-use** (solo slot cloud / Claude — ADR 0022 §5):
  `AnthropicLLM.generateWithTools` itera LLM↔tools hasta que el modelo emite
  el `respond` terminal (`{text, emotion}`). El local (Qwen 3b) **no** recibe
  tools (no hace tool-use fiable).
- **Seguridad**: `FsScope` confina los paths a una allowlist (containment +
  anti-symlink vía `realpath`); `ShellAllowlist` valida comando + args por
  regex. Ambos desde `modules.config.yaml`.
- **Aprobación** (ADR 0022 §4): el `ApprovalGate` (server) correla la petición
  por `requestId` y pausa el turno hasta el `tool:approval` del cliente (o un
  timeout). El modal del desktop (`ToolApprovalModal`) lo materializa —
  aprobación por acción, sin "remember".
- **Memoria** (ADR 0022 §6): cada acción (ejecutada o cancelada) se persiste
  como turno `role:'tool'` por el mismo WAL + drainer, con los detalles en
  `metadata` (`ToolTurnMetadata`). Así Shiro recuerda lo que hizo. Al cliente
  le llega solo un informe corto (`tool-report.ts`: herramienta, sobre qué,
  cómo acabó y si tuvo permiso), con `tool:reported` y en la instantánea.
- **Routing** (ADR 0022 §5): el `HybridRouter` gana la dimensión
  `requires_tools` (fast-path determinista + flag del clasificador) que fuerza
  cloud cuando el turno va a necesitar tools.

## Self-improvement: worktree aislado + propose-only

El hito **Self-improvement** (ver [ADR 0023](adr/0023-shiro-self-improvement-propose-only.md))
lleva lo agéntico un paso más: Shiro propone **PRs a su propio repo**. Es
_propose-only_ — el humano siempre mergea. Vive en `core-host/src/selfdev/`,
reusa el loop tool-use y el `ApprovalGate` del hito Agentic, y **solo se activa
en entorno de desarrollo** (repo clonado + `git`/`gh`/`npm`) y **si `selfdev.enabled: true`**
(apagado por defecto desde P-01; en el binario queda apagado por auto-detección con `git rev-parse` + `gh`).

**Trigger**: la tool `selfdev:propose` (tier `confirm`, en el registry del
chat). Cuando el usuario pide "proponé un fix para X", el LLM cloud la llama; el
modal de aprobación arranca la sesión **en background** (no bloquea el turno).

El **`SelfDevSession`** orquesta la secuencia determinista (el LLM solo razona
código):

1. **setup** — `git fetch` + worktree aislado (`../shiro-selfdev`, rama
   `shiro/<topic>`) + `linkNodeModules` (enlaza el `node_modules` del repo sin
   `npm ci`: terceros → repo por junction, `@proyecto-shiro/*` → worktree, para
   que build/eval validen el código del worktree).
2. **generate** — sub-loop `generateWithTools` con un `IToolsRegistry` de fs
   **scoped al worktree** (todas `auto`) + **denylist de inmutables**
   hardcodeada (carácter, ADRs, `config/`, `safety/`, `.env*`): si el LLM
   intenta escribir uno, recibe `IMMUTABLE_PATH`. Usa `max_tokens` alto (el
   `content` de un `fs:write` de un archivo entero no entra en los 1024 del chat).
3. **verify** — reconstruye `core` (único `dist` cross-package) + corre el eval
   (`format:check`/`lint`/`typecheck`/`test`). Si falla, realimenta la salida y
   reintenta la generación (máx `max_fix_iterations`).
4. **PR** — si el eval está verde: commit + push a `shiro/<topic>` + segundo
   modal de aprobación (con el `git diff`) → `gh:pr-create` (allowlist
   **hardcodeado** a `gh pr create` — no puede mergear ni hacer releases)
   (hoy el push ocurre antes del modal y el modal solo muestra
   `git diff --stat`, que omite los archivos nuevos: ver SEC-14 en la tabla de
   seguridad).
5. **cleanup** — quita el worktree (solo en éxito; en fallo lo deja para
   inspección — el `remove` en Windows borra el dir con `fs.rm` junction-safe,
   porque `git worktree remove` deja el `node_modules` enlazado).

**Fronteras duras** (no "si el LLM se acuerda"): eval-antes-de-PR e
inmutabilidad son estructurales; `git push` está acotado por regex a ramas
`shiro/…` (nunca develop/main); el `HybridRouter` fuerza cloud para los gatillos
de self-dev (`self-dev`, `PR`, `pull request`).

**Cliente**: eventos `selfdev:progress`/`selfdev:done` → zona de actividad al
pie del hilo (paso en curso + link del PR o motivo del fallo). Los dos modales de aprobación
reusan el `ToolApprovalModal` del hito Agentic. Al terminar, Shiro lo anuncia
por voz, con un aviso del sistema que pasa por la cola de turnos.

**Memoria**: el resultado de cada sesión se guarda como turno `role:'tool'` y
el anuncio como turno del asistente (`selfdev-memory.ts`, PR #94). **Sin
implementar**: retomar una sesión (qué propuso y por qué), una tool de edición
por parche (hoy reescribe el archivo entero) y orquestación multi-agente; ver
la tabla [Roadmap](../README.md#roadmap).

## Seguridad y modelo de confianza

El modelo de amenaza vigente es **local, un solo usuario, sin exposición de red
intencional**. Bajo ese supuesto, varias fronteras se dejaron abiertas a
propósito y otras son salvaguardas reales. La revisión transversal de 2026-07
([`security-review-2026-07.md`](security-review-2026-07.md)) las cataloga; lo
esencial:

- **Salvaguardas reales** (a mantener): spawn **sin shell** en `shell:exec`
  (cero inyección), `ShellAllowlist` (comando + args por regex) y `FsScope`
  (containment + anti-symlink) para las tools agénticas; **denylist de
  inmutables hardcodeada** y `gh` acotado a `gh pr create` en self-dev;
  `ApprovalGate` con timeout para las tools `confirm`; cota de vueltas del
  tool-loop; CSP sin `unsafe-eval` y chat que renderiza texto plano.
- **Fronteras abiertas** (deuda): el WebSocket `/bus` y el HTTP de audio del
  `core-host` escuchan solo en `127.0.0.1` salvo `SHIRO_BIND_HOST` y rechazan
  un `Origin` ajeno, pero sin autenticación: un proceso local todavía se
  conecta y recibe el historial (`memory:snapshot`). Compose publica Letta y
  Whisper solo en `127.0.0.1` salvo `LETTA_BIND` y `WHISPER_BIND`, y el WS
  `/stt` de Whisper corta por tope de audio y por inactividad y rechaza un
  `Origin` ajeno, pero sigue sin autenticación.
  [ADR 0027](adr/0027-autenticacion-token-bus-stt-multicliente.md) (Accepted,
  **en curso**: ver su enmienda del 2026-11-13) decide token compartido en el handshake,
  `SHIRO_BIND_HOST` con default `127.0.0.1`, allowlist de `Origin` y
  aprobaciones ligadas al cliente; sustituyó al
  [ADR 0025](adr/0025-modelo-de-confianza-local-y-superficie-de-red.md), que
  nunca se implementó.

Cualquier cambio en las fronteras de confianza (auth, bind, permisos de tools,
ACL de Tauri) debe cumplir —o superseder— el ADR 0027 y actualizar su fila en
la tabla SEC-xx de [`security-review-2026-07.md`](security-review-2026-07.md).

## Evolución de transportes

Desde [ADR 0012](adr/0012-split-cliente-server-core-host.md), el cliente
desktop corre en **su propio proceso** y habla con el `core-host` por
**WebSocket**: el server monta un `WebSocketServerTransport` (que también
aloja la ruta HTTP del audio TTS) y el cliente un `WebSocketTransport`, cada
uno sobre su `InProcessTransport` local. Conforme lleguen clientes en otros
dispositivos, se añaden transports nuevos **sin tocar los módulos existentes**.

```mermaid
graph LR
    subgraph "Primitiva in-process (bus local de cada proceso)"
        Bus1[EventBus] --> IPT1[InProcessTransport]
    end

    subgraph "Hoy — desktop en proceso aparte (WebSocket)"
        Bus2[EventBus server] --> IPT2[InProcessTransport]
        Bus2 --> WSDesk[WebSocketServerTransport]
        WSDesk -.localhost.-> ClientDesk[Cliente Tauri]
    end

    subgraph "Cuando llegue móvil"
        Bus3[EventBus] --> IPT3[InProcessTransport]
        Bus3 --> WSMob[WebSocketTransport]
        WSMob -.network.-> Mobile[App móvil]
    end

    subgraph "Cuando llegue Arduino"
        Bus4[EventBus] --> IPT4[InProcessTransport]
        Bus4 --> Ser[SerialTransport]
        Ser -.USB.-> Ard[Arduino]
    end

    subgraph "Cuando llegue IoT"
        Bus5[EventBus] --> IPT5[InProcessTransport]
        Bus5 --> MQTT[MQTTTransport]
        MQTT -.broker.-> HA[Home Assistant]
    end
```

**Importante:** los módulos existentes (LLM, TTS, etc.) **no cambian**
cuando se añade un transporte nuevo. Solo se inyecta el transport
adicional al EventBus en el arranque. Ver
[ADR 0003](adr/0003-transport-abstraction-device-registry.md).

### Estado de conexión del transport

`ITransport` no cambia. Los transports con conexión real implementan además
`IObservableTransport` (`packages/core/src/interfaces/ITransport.ts`):
`getState(): TransportState` (`'connecting' | 'open' | 'closing' | 'closed'`) y
`onStateChange(handler)`, que devuelve la función de baja y solo notifica
cuando el estado cambia (un listener que lanza se loguea y no afecta a los
demás). `WebSocketTransport` lo implementa; `InProcessTransport` y el
transport del servidor no. Sin conexión abierta, `send()` no encola: rechaza
con `TransportNotOpenError`, y `EventBus.emit` ya captura y loguea ese
rechazo. La UI se entera del estado por `onStateChange`. El contrato
(`TransportState`, `TransportStateHandler`, `IObservableTransport`,
`TransportNotOpenError`) es **definitivo** y lo hereda el
ADR 0033 (por redactar). Solo detecta
el **cierre** del socket, no un socket medio abierto: eso es el heartbeat
(R-101, ADR 0033). Ver la enmienda de 2026-11-13 del
[ADR 0013](adr/0013-protocolo-websocket-eventbus.md).

### Multi-cliente (planificado)

Con un segundo cliente (la [estación holográfica](estacion-holografica.md),
[ADR 0026](adr/0026-estacion-holografica-pepper-ghost-cliente-ligero.md)) el
bus necesita `clientId` de origen, destino explícito por modalidad resuelto por
un `OutputRouter` (ADR 0026 §6) y el token de
[ADR 0027](adr/0027-autenticacion-token-bus-stt-multicliente.md). Nada de esto
está implementado: hoy `emit()` hace broadcast a todos los clientes. El plan de
mejora lo programa en su Fase 5.

## Configuración

Dos archivos YAML en `config/`:

- **`modules.config.yaml`**: qué implementación se usa en cada slot
  (LLM, TTS, STT, Memory, Avatar, Router). Cadenas de fallback.
- **`devices.config.yaml`**: catálogo de dispositivos IoT/Arduino
  controlables (placeholder hoy, se llenará junto con los bridges).

El `ModuleLoader` (ya implementado) lee el primero al arrancar y
valida con **zod**. El `DeviceRegistry` (interfaz definida, sin impl
todavía) leerá el segundo.

Ver [ADR 0006](adr/0006-config-validation-zod.md).

## Personalidad y personaje

El "carácter" del companion (Shiro) vive en
`packages/core/src/character/characters/default.yaml`. Contiene:

- Identidad (nombre, pronombres, backstory).
- Rasgos de personalidad y estilo de habla.
- Mapeo de **emociones → parámetros TTS y expresiones del avatar**.

El `CharacterLoader` carga este YAML al arrancar el `core-host` y
`buildSystemPrompt` lo convierte en el system prompt que se inyecta en cada
conversación; los parámetros emocionales se propagan al TTS
(`emotion → stability` en ElevenLabs, `emotion → style` en Gemini) y al Orbe/Avatar (`emotion → expresión`) en cada
respuesta.

El **orbe** consume el campo `emotion` del payload de `llm:responded` y la
enseña con la intensidad y el pulso de su brillo, siempre blanco: los valores
son los del canon (`docs/design/shiro-design-master/expressions.json`). Solo al
hablar el blanco se funde con el azul del pelo, y la mezcla sigue el volumen
real de la voz. Ver la nota del 2026-12-24 en el
[ADR 0009](adr/0009-orbe-placeholder-avatar.md).

## Cómo añadir un módulo nuevo (en 5 pasos)

1. Decide qué interfaz implementa (`ILLMModule`, `ITTSModule`, etc.).
   Si no encaja, considera si necesitas una nueva interfaz (escribe un ADR).
2. Crea la clase en `packages/core/src/modules/<categoría>/MiModulo.ts`.
3. Implementa los métodos de la interfaz. Comunica vía EventBus.
4. Registra su factory con `loader.register('<Nombre>', …)` en
   `packages/core-host/src/bootstrap.ts` y actívalo en
   `config/modules.config.yaml` (campo `active` del slot).
5. Añade tests en `packages/core/tests/unit/` y opcionalmente
   integración en `packages/core/tests/integration/`.

Tiempo objetivo: menos de 2 horas para un módulo simple.

## Cómo añadir una pantalla nueva al cliente

1. Crea `packages/desktop/src/screens/MiScreen/` con `MiScreen.tsx` e
   `index.ts`.
2. Suscríbete a eventos del bus con `useBusEvent` y/o lee state del
   reducer con `useCompanionState`.
3. Si necesitas state UI local, usa `useState` en el propio componente.
4. Añade su `ScreenId` y su entrada en `SCREENS`
   (`packages/desktop/src/layout/types.ts`), su icono en
   `packages/desktop/src/layout/Sidebar.tsx` y su render en `App.tsx`.
5. Tests con Vitest + React Testing Library en
   `packages/desktop/tests/`.

## Referencias internas

- [`adr/`](adr/) — historial completo de decisiones arquitectónicas.
- Tabla [Roadmap del README](../README.md#roadmap) — estado de los hitos y
  hoja de ruta (fuente única).
- [`estacion-holografica.md`](estacion-holografica.md) — plan del hito 12
  (planificado, sin empezar).
- [`security-review-2026-07.md`](security-review-2026-07.md) — revisión de
  seguridad con la tabla viva SEC-xx.
- [`plan-mejora-2026-11.md`](plan-mejora-2026-11.md) — plan de mejora
  (propuesta pendiente de aprobación ítem a ítem).
- [`revision-estado-2026-11.md`](revision-estado-2026-11.md) — revisión del
  estado que sostiene el plan.
- [`design-mockup/`](design-mockup/) — bundle del prototipo de Claude
  Design (referencia visual, no código de producción).
- [`../plan-modular-ai-companion.md`](../plan-modular-ai-companion.md) —
  visión y plan original (histórico — conserva la numeración antigua
  de fases).
