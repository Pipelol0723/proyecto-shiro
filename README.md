# Proyecto Shiro

AI Companion modular con avatar tipo VTuber, voz en tiempo real, memoria
persistente y sistema de módulos intercambiables. Diseñado para crecer:
empieza como asistente desktop, escala a IoT, móvil, Arduino y robots.

> **Estado (2026-11-12)**: hitos 1 a 11 hechos; el 12 (estación holográfica)
> está planificado y sin empezar. Lo que toca ahora es el
> [plan de mejora](docs/plan-mejora-2026-11.md), una propuesta pendiente de
> aprobación ítem a ítem que sale de la
> [revisión del estado](docs/revision-estado-2026-11.md) (fichas en el
> [anexo](docs/revision-estado-2026-11-anexo.md)). El estado vive solo en la
> tabla de la sección [Roadmap](#roadmap). Lo mantiene una persona, sin horas
> fijas ni plazos, con agentes de IA como apoyo. Arquitectura viva en
> [`docs/architecture.md`](docs/architecture.md); historial de decisiones en
> [`docs/adr/`](docs/adr/).

<a id="roadmap"></a>

## 🗺️ Roadmap

Esta tabla es la **única fuente** del estado de los hitos y de la hoja de ruta
([ADR 0029](docs/adr/0029-proceso-de-mantenimiento-de-una-persona.md)): los
demás documentos enlazan aquí y no la copian. Los hitos van numerados por
orden de la tabla (1 a 12, numeración de `CLAUDE.md` desde ADR 0008); la
numeración Fase 0-7 del [plan inicial](plan-modular-ai-companion.md) queda en
el histórico. «Ahora» y «Siguiente» siguen el
[orden de trabajo](docs/plan-mejora-2026-11.md#orden-de-trabajo-desde-el-2026-12-04)
que el dueño fijó el 2026-12-04. Ese orden no aprueba nada: las Fases 3 y 4
siguen pendientes de aprobación y la iniciativa se aprueba bloque a bloque.

| Hito                                                            | Estado                                                 | ADR                              | Notas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Setup**                                                       | ✅ completo                                            | 0002                             | Monorepo, CI (Ubuntu y Windows), ADRs, CLAUDE.md. `develop` exige los checks `verify` y `verify-windows`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Core**                                                        | ✅ completo                                            | 0001, 0003-0007                  | EventBus, Orchestrator, ModuleLoader, 9 interfaces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Cliente desktop**                                             | ✅ completo                                            | 0008-0011                        | Vite + React + TS, orbe, tema «Shiro», tres destinos (Conversación, Shiro y Sistema), EventBus wiring                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **LLM**                                                         | ✅ completo                                            | 0012-0016                        | `core-host` (Node + WebSocket), OllamaLLM (`qwen2.5:3b`), AnthropicLLM (`claude-sonnet-4-6`), HybridRouter, pipeline conversacional                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Memoria**                                                     | ✅ completo                                            | 0017, 0018                       | Letta (SDK oficial, embeddings `mxbai-embed-large` en Ollama) + WAL SQLite con drainer, auto-provisión y `memory:snapshot`. Aún sin backup.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **STT**                                                         | ✅ completo                                            | 0019                             | faster-whisper (`small`, `int8`) en microservicio Python (Docker + CUDA), AudioWorklet, push-to-talk y WS directo cliente↔servicio                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **TTS**                                                         | ✅ completo                                            | 0020, 0034                       | ElevenLabs + SystemTTS de respaldo, in-process en core-host; audio HTTP efímero, cancelable, mute por cliente. Cadena de voz configurable; voz diseñada de Gemini (`GeminiTTS`) implementada y sin activar: [cómo probarla](#voz-de-gemini-probarla-y-pasar-al-nivel-de-pago)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Avatar Live2D**                                               | ✅ completo                                            | 0021                             | Hiyori (provisional) con `pixi-live2d-display-lipsyncpatch` y Cubism Core 4.2.2, fallback al orbe, lip-sync y expresiones                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Packaging Tauri**                                             | ✅ completo                                            | 0024                             | Binario Windows con sidecar `core-host`, tray, setup wizard con API keys. El auto-updater está en el código pero nunca ha servido una actualización: el release v0.1.0 sigue en borrador.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Agentic tools**                                               | ✅ completo                                            | 0022                             | fs y shell con allowlist, loop tool-use en Claude, modal de aprobación, turnos `role:'tool'`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Self-improvement**                                            | ✅ completo                                            | 0023                             | PRs propose-only desde un worktree aislado, eval gate, solo en dev. El resultado de cada sesión se guarda en memoria (PR #94); retomar una sesión sigue pendiente.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Plan de mejora — Fase 1: contención y red cerrada               | ✅ hecha (2026-11-13); falta el release firmado (P-09) | 0029                             | Hecho: self-dev apagado por defecto (P-01, `selfdev.enabled: false`, PR #102), suite verde en Windows, logger que serializa `Error` y `npm run verify` (P-02, PRs #101, #104 y #106), CI con audit de producción, permisos mínimos, dependabot y check obligatorio (P-04, PRs #107 y #108), bus y `/audio` en loopback con `Origin` validado y aprobación estricta (P-05, PRs #116 y #117), voz que no se corta al cambiar de pantalla (P-07b, PR #121), estado de conexión visible (P-07a, PRs #127 y #131), herramientas de desarrollo al día dentro de su major (P-44, PRs #129, #130 y #132), modal de aprobación con foco en Cancelar y contraste legible (P-08, PR #105), Letta y Whisper publicados solo en loopback con Letta fijada por digest (P-06a, PR #134), Whisper con topes de audio, `Origin` validado y usuario sin root (P-06b, PR #136), y AGENTS.md generado desde CLAUDE.md y comprobado en `verify` (P-03a, PR #137). Con esto se cumple el gate de la fase. Hecho también P-03b: plantilla de encargo (PR #138), `.gitignore` acotado (PR #139) y ramas muertas borradas. De P-09 están hechas las Actions fijadas por SHA (PR #140); el release firmado, con clave nueva, espera a que haya una versión que publicar. Ver [`docs/plan-mejora-2026-11.md`](docs/plan-mejora-2026-11.md). |
| Plan de mejora — Fase 2: datos a salvo y diagnóstico            | ✅ sin ítems (aprobada el 2026-11-14); cierre aplazado | —                                | Hecho: copia de la memoria fuera del portátil con restauración ensayada (2026-11-28), health «listo», push-to-talk probado por el dueño, latencia medida, CI también en Windows y diario de uso arrancado. La memoria se puede borrar en Sistema: lo de hoy, la última semana o todo, y los logs de Docker rotan (P-11b). TypeScript 6.0 (P-45). No queda ningún ítem por hacer: falta que el dueño dé la fase por cerrada.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Estación holográfica** (hito 12)                              | ⏳ planificado, sin empezar                            | 0026, 0027                       | Pepper ghost + cliente ligero; plan en [`docs/estacion-holografica.md`](docs/estacion-holografica.md). Su prerrequisito, ADR 0027 (token, bind, Origin), está Accepted y en curso: falta el token. Sin fecha desde el 2026-11-14: el protocolo multicliente que necesita está en espera.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Ahora**                                                       |                                                        |                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Iniciativa de Shiro: la base y hablar primero (bloque 1)        | ✅ hecho (2026-12-07); falta probarlo con la app real  | 0036                             | Shiro empieza turnos: saluda, comenta tras un silencio largo y avisa de recordatorios. Ya están la cola de turnos, la hora en el contexto, la primera señal de presencia, el contador de gasto con su tope a la vista en la app, el turno propio, que puede callar y no se abre con el tope alcanzado, y los disparos: con la iniciativa activa en Sistema (apagada por defecto), saluda al abrir y al volver y comenta tras un silencio largo, y calla si el dueño no está delante, está escribiendo o ya suena una voz. Los recordatorios y temporizadores se piden hablando y se dicen a su hora, también con la iniciativa apagada. Pasos IN-F e IN-0 a IN-6 del [plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Siguiente** (en el orden que fijó el dueño el 2026-12-04)     |                                                        |                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 1. Iniciativa de Shiro: bloques 2 a 6                           | ⏳ 2-4 y 6 en parte, sin probar; resto por aprobar     | 0037 a 0039; resto por escribir  | Memoria con tipos y ámbitos: Shiro ya apunta temas y fechas al repasar la conversación y los tiene presentes en tus turnos (ME-2), con la iniciativa en `normal` o `high` los saca por su cuenta (ME-3), y lo que habláis con el modo «En directo» puesto va a una memoria pública aparte, sin tu memoria privada ni tus apuntes (ME-4, 2026-12-08). Además, con esa iniciativa opina tras una pausa y propone un descanso o mirar qué le falla, esto último solo de palabra (IN-9, 2026-12-09). Con los sentidos encendidos en el archivo, sabe qué tienes delante, si te has ido, si suena música y si hay llamada en Discord (SE-1 y SE-3). Un recordatorio dicho sin ti delante sale además como notificación del sistema, si la activas en la app (SE-2, 2026-12-10). Sabe por OBS si emites y cuenta los mensajes del chat de Twitch sin guardarlos (D-1, 2026-12-11). Falta probar todo esto con la app real. Después, tres modos de autonomía, más sentidos (correo, casa) y, en los directos, copresentar, dirigir la producción y jugar (D-2 a D-8; D-9, aplazado). La vida propia del avatar (bloque 5) va con los puestos 11 y 12. Algunos pasos piden antes ítems de las Fases 3, 4 y 5. Detalle en el [plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos). |
| 2. Rediseño de la app: tema «Shiro» y tres destinos             | ⏳ en curso: RD-1 a RD-5 hechos                        | enmiendas de 0008 y 0016         | Un solo tema, tres destinos, chip de estado y modo dev. RD-1, el tema (paleta, tipografía y forma), RD-2, la navegación de tres destinos, RD-3, el escenario de la conversación con el orbe del canon, RD-4, el hilo, y RD-5, los avisos, están hechos y sin probar con la app real. Pasos RD-1 a RD-10 en el [plan](docs/plan-mejora-2026-11.md#vía-paralela-rediseño-de-la-app).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 3. Modo overlay                                                 | ⏳ siguiente; puede ir en paralelo con el rediseño     | enmienda de 0024 §3              | Ventana flotante siempre encima, estilo VTuber. Empieza por la enmienda del ADR, que acepta el dueño.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 4. Modelos locales                                              | ⏳ siguiente                                           | —                                | Las decisiones abiertas del modelo con ejemplos, medir oír, hablar, memoria y visión, y el conjunto de datos de la personalidad. El ajuste fino espera a una GPU con más VRAM.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 5. Self-dev y seguridad: núcleo de la Fase 3                    | ⏳ por aprobar; en paralelo o después                  | enmiendas de 0022, 0023 y 0024   | Suite «contrato de seguridad», push de self-dev tras la aprobación, eval aislado, shell validado por argumento y permiso con vista completa; self-dev se reactiva al cerrarlo.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 6. Shiro detecta sola un juego o un directo                     | 💡 por diseñar                                         | enmienda de 0035                 | Hoy lo indica el dueño. Se apoya en el sentido «equipo» y en saber que hay un directo.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 7. Orquestación multi-agente / multi-modelo                     | 💡 por diseñar                                         | ADR nuevo, por escribir          | Un router por papeles en vez de local o nube. Antes hacen falta: contabilidad del gasto en cloud (IN-3), la tool de parche y varias sesiones reales de self-dev.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 8. Plan de mejora — Fase 3: el resto                            | ⏳ por aprobar                                         | ADR nuevo; enmiendas 0021 y 0024 | Lo que no entra en el puesto 5: tests de Whisper en CI, licencia y avisos de terceros, self-dev apagado en el binario, vite 8 y vitest 5.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 9. Ideas sin compromiso                                         | 💡 ideas                                               | —                                | Las filas de «Ideas sin compromiso», más abajo.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 10. Plan de mejora — Fase 4 (recortada): turno correcto         | ⏳ por aprobar                                         | ADR nuevo propuesto en el plan   | Tool-loop honesto, SDK de Anthropic 1.x y datos separados de instrucciones en el contexto. Recortada el 2026-11-14: las URLs de servicios por entorno esperan con el resto de la Fase 5.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 11. Avatar: cambio de modelo en caliente                        | ⏳ siguiente (paso AV-3)                               | 0028, 0035                       | Shiro tendrá tres modelos (chibi, 2D y 3D) que se cambian en caliente, en modo normal y overlay. La chibi por capas ya está en la app; sigue elegir modelo a mano. Con él van el estado «somnolienta» y que Shiro decida dormirse. Orden en el [plan](docs/plan-mejora-2026-11.md#vía-paralela-avatar-y-modelos).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 12. Gestos en reposo del avatar                                 | ⏳ su parte de diseño va primero                       | —                                | Gestos en reposo y emoción con inercia: primero en el prototipo y después en la app, junto con las caras de sueño (VP-2 y VP-3).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Ideas sin compromiso** (puesto 9)                             |                                                        |                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Retomar sesiones de self-dev                                    | 💡 idea                                                | 0023                             | Hoy se guarda el resultado de la sesión, no su plan.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Modelos locales mayores y voz sintética local (UTAU)            | 💡 cuando haya una GPU con más VRAM                    | 0020                             | Hoy todo corre en una GTX 1650 de 4 GB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Plugins                                                         | 💡 idea                                                | —                                | Sistema de extensiones.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Arduino bridge                                                  | 💡 idea                                                | —                                | `@proyecto-shiro/arduino-bridge` (Serial USB).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| IoT bridge                                                      | 💡 idea                                                | —                                | MQTT, Home Assistant.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Aplazado** (hasta que el dueño lo pida)                       |                                                        |                                  |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Plan de mejora — Fase 5 (reducida): entradas del bus y secretos | ⏸️ aplazada                                            | —                                | Reducida el 2026-11-14: validación de lo que entra por el bus y cuidado de los secretos. El protocolo multicliente y el token esperan a que se planee un segundo cliente.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Protocolo multicliente y token (resto de la Fase 5)             | ⏸️ en espera                                           | 0027 (+ ADR nuevo propuesto)     | `clientId`, unicast y token en el handshake. Es la puerta de la estación, del móvil y de cualquier segundo cliente; se retoma cuando se planee uno. Con él esperan la topología por entorno y la URL de STT publicada (de la Fase 4).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Modelos 2D y 3D de Shiro                                        | 💡 cuando existan el arte y el modelo                  | 0028                             | 2D en Live2D (torso primero) y 3D en VRM (`@pixiv/three-vrm`, con su ADR). Entran como un motor o un manifiesto más (paso AV-8).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Móvil                                                           | 💡 idea                                                | —                                | `@proyecto-shiro/mobile` por WebSocket; necesita el protocolo multicliente, en espera.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## Stack

- **TypeScript** (ESM, strict) + **Node.js 22**
- **npm workspaces** para el monorepo
- **Vite + React 18** para `@proyecto-shiro/desktop` (cliente)
- **Tauri 2.0** empaqueta el cliente como binario nativo Windows (sidecar `core-host`, tray, auto-updater firmado) — ver ADR 0024
- **Ollama + Qwen 2.5** para LLM local
- **Claude Sonnet** vía Anthropic SDK para LLM cloud
- **faster-whisper** (microservicio Python) para STT
- **ElevenLabs** (cloud, primary hoy) + **SystemTTS** (voz del OS, fallback) para TTS, con **Gemini** (voz diseñada, ADR 0034) como primera opción opcional de la cadena (in-process en core-host, audio HTTP efímero)
- **Letta** (Docker) para memoria larga, **LocalMemory** SQLite como fallback
- **Live2D Cubism SDK Web** (Core **4.2.2**) + **pixi-live2d-display-lipsyncpatch** (PixiJS v7) para avatar 2D con lip-sync
- **Vitest** para tests

## Requisitos

- Node.js 22 (22.13 o posterior), la versión de `.node-version`. Es la que usan el CI y el sidecar del binario; con otra, `build:sidecar` se niega a empaquetar
- npm >= 10
- **Rust 1.90+** (solo para `tauri:dev` y `tauri:build` — el modo dev de Vite no lo requiere). Instala desde [rustup.rs](https://rustup.rs/).
- En Windows: **Microsoft C++ Build Tools** + **WebView2 Runtime** (preinstalado en Windows 11). Tauri lo verifica al primer `tauri:dev`.
- **Ollama** (LLM local y embeddings de la memoria) y **Docker Desktop** (Letta y Whisper): necesarios para los hitos LLM, Memoria y STT (ver sus secciones).
- Python 3.11 solo si corres Whisper sin Docker.
- Hardware de referencia: un portátil con una GTX 1650 de 4 GB. La config por defecto (`qwen2.5:3b`, Whisper `small` en `int8`, avatar a 30 fps) está pensada para él.

## Setup local

```bash
# Clonar y entrar
git clone https://github.com/Pipelol0723/proyecto-shiro.git
cd proyecto-shiro

# Asegurarse de estar en develop
git checkout develop

# Instalar dependencias (npm instala todos los workspaces)
npm install

# Compilar core primero: core-host y desktop importan sus tipos desde packages/core/dist
npm run build -w @proyecto-shiro/core

# Verificar que todo compila
npm run typecheck

# Ejecutar tests
npm test
```

## Arrancar la app como binario nativo (Tauri)

Tras el hito Packaging (ADR 0024), el cliente desktop se ejecuta dentro
de un binario Tauri 2.0 con tray icon y close-to-tray. Para arrancarlo
en modo dev:

```bash
# Los iconos ya están commiteados en packages/desktop/src-tauri/icons/.
# Solo si cambias el logo: npx @tauri-apps/cli icon <png-cuadrado> (los sobrescribe; ver su README)

# Arrancar Tauri (esto compila Rust la primera vez — ~3-5 min)
npm run tauri:dev -w @proyecto-shiro/desktop
```

Tauri arranca Vite por debajo y abre la ventana cuando todo está listo.
La X de la ventana minimiza al tray; para salir realmente, click derecho
en el tray icon → Salir.

### El `core-host` viaja como sidecar

Desde el PR del sidecar (ADR 0024 §2), el binario empaquetado **lanza el
`core-host` por su cuenta** — no hace falta abrir una terminal aparte. El
proceso Node se empaqueta como `.exe` y Tauri lo arranca al abrir y lo
mata al salir.

Para construir el sidecar (necesario antes de `tauri:build`, y para que
`tauri:dev` lo lance en lugar de pedirte el core-host a mano):

```bash
# 1. Compila core + core-host (el sidecar bundlea el JS ya compilado)
npm run build -w @proyecto-shiro/core -w @proyecto-shiro/core-host

# 2. Empaqueta el core-host como .exe + copia el binario nativo de SQLite
#    y las configs YAML a src-tauri/binaries|resources/
npm run build:sidecar -w @proyecto-shiro/desktop
```

La primera vez `pkg` descarga el runtime base de Node (~40 MB, cacheado).
El resultado queda en `packages/desktop/src-tauri/binaries/` (gitignored;
se reconstruye en cada release).

**En `tauri:dev`** el `beforeDevCommand` arranca **solo Vite** — el
`core-host` lo provee el sidecar, no un segundo proceso. Por eso:

- Si corriste `build:sidecar`, Tauri lanza el sidecar empaquetado (que **no**
  hereda el `.env` de la raíz: sus keys salen de su propio entorno o del
  `secrets.env` que se escribe desde Sistema — ver el bloque de API keys abajo).
- Si NO lo corriste, no hay `core-host`: arráncalo a mano en otra terminal
  con `npm run dev -w @proyecto-shiro/core-host` y el cliente se conecta por
  WS igual.

> Antes el `beforeDevCommand` levantaba también un `core-host` con `tsx`,
> que chocaba con el sidecar por el puerto `9876` (`EADDRINUSE`) y hacía que
> la app leyera las keys del `.env` en vez del `secrets.env`. Ya no: en
> `tauri:dev` solo corre el sidecar. (Y si dos `core-host` coinciden, el que
> llega tarde se aparta en silencio en lugar de crashear.)

> **API keys en modo empaquetado**: el binario no tiene un `.env` al lado,
> así que las keys se introducen **desde la app** — **Sistema** →
> _Claves_ → pega tu `ANTHROPIC_API_KEY` / `ELEVENLABS_API_KEY` /
> `GEMINI_API_KEY` y Guardar. El core-host las persiste en un `secrets.env` en el dir de datos
> del usuario; **reinicia Shiro** (tray → Salir y reabrir) para aplicarlas.
> En `npm run dev` el `.env` de la raíz tiene prioridad. Ver ADR 0024 §6.

Para producir el `.msi` distribuible (requiere el sidecar ya construido):

```bash
npm run build:sidecar -w @proyecto-shiro/desktop   # si no lo hiciste ya
npm run tauri:build -w @proyecto-shiro/desktop
```

El binario sale en `packages/desktop/src-tauri/target/release/bundle/msi/`.

### Cortar un release (CI firmado)

El workflow `.github/workflows/release.yml` construye el binario Windows
**firmado** y lo publica como Release en GitHub (con los artefactos del
auto-updater). Se dispara al pushear un tag de versión.

> El único release, v0.1.0, sigue en **borrador**: el auto-updater existe pero
> nunca ha servido una actualización. Las versiones son tags `vX.Y.Z` sobre
> `develop` y no se corta ninguno nuevo sin la checklist pre-release de
> [ADR 0029](docs/adr/0029-proceso-de-mantenimiento-de-una-persona.md) (ver
> [`CONTRIBUTING.md`](CONTRIBUTING.md)).

```bash
# Sube la versión en packages/desktop/src-tauri/tauri.conf.json y Cargo.toml,
# luego:
git tag vX.Y.Z
git push origin vX.Y.Z
```

El CI deja el Release como **borrador**: revisa los assets (`.msi`, `.exe`,
`latest.json`) y **publícalo a mano** para que el auto-updater lo vea
(lee `releases/latest`). Requiere el secret `TAURI_SIGNING_PRIVATE_KEY`
configurado — ver [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Arrancar la app (modo dev sin binario — solo navegador)

Desde ADR 0012, el companion se reparte en **dos procesos**: el servidor
Node (`@proyecto-shiro/core-host`) que tiene los módulos LLM/Router/etc.
y el cliente desktop (`@proyecto-shiro/desktop`) que pinta la UI. Hablan
por WebSocket.

```bash
# Arranca ambos en paralelo (concurrently)
npm run dev
```

El cliente abre `http://localhost:5173` en el navegador y se conecta a
`ws://localhost:9876/bus`. Si el server tarda en arrancar, el cliente
reintenta con backoff exponencial — verás logs de reconexión.

Para arrancar solo uno:

```bash
npm run dev -w @proyecto-shiro/core-host   # solo el server
npm run dev -w @proyecto-shiro/desktop     # solo el cliente
```

Configurable por env (ver `.env.example`):

- `ANTHROPIC_API_KEY` — sin esto, el slot cloud no responde y el `HybridRouter` cae a Ollama solo. Conseguir una key en [console.anthropic.com](https://console.anthropic.com).
- `ELEVENLABS_API_KEY` — voz neuronal; sin ella todo sale por SystemTTS (o por Gemini si lo activas)
- `GEMINI_API_KEY` — voz diseñada de Gemini; solo se usa si activas la cadena con Gemini ([guía](#voz-de-gemini-probarla-y-pasar-al-nivel-de-pago)); sin ella esa cadena sigue con ElevenLabs y luego con SystemTTS
- `LETTA_SERVER_PASSWORD` — ver [Memoria](#requisitos-para-el-hito-memoria-letta)
- `SHIRO_HOST_PORT` — puerto del WS (default 9876)
- `VITE_SHIRO_HOST_URL` — URL que usa el cliente (default `ws://localhost:9876/bus`)
- `LOG_LEVEL` — `debug` | `info` | `warn` | `error`
- `SHIRO_MODULES_CONFIG` — ruta al YAML de módulos (default `../../config/modules.config.yaml`, relativa a `packages/core-host`)
- `SHIRO_CHARACTER` — ruta al YAML del personaje (default `../core/src/character/characters/default.yaml`)

El host de Ollama no se lee del entorno: sale de `llm.local.config.host` en
`config/modules.config.yaml`. Las variables `WHISPER_*` las lee docker-compose
del mismo `.env` (ver STT).

El `.env` se carga automáticamente al arrancar el server (flag `--env-file-if-exists` en el script `dev`). Copia `.env.example` a `.env` y rellena.

### Requisitos para el hito LLM

- **Ollama** corriendo en `localhost:11434` con `qwen2.5:3b` descargado (`ollama pull qwen2.5:3b`). Para GPUs con más VRAM, sube a `:7b` o `:14b` editando `config/modules.config.yaml`.
- **Anthropic API key** (opcional pero recomendada para que el `HybridRouter` pueda escalar a Claude en preguntas complejas).
- Al arrancar, el servidor pide a Ollama que cargue ese modelo, sin esperarlo. Cargar tarda de unos segundos a varios minutos según la memoria libre del equipo. Si le hablas antes de que acabe y el turno agota su minuto, el aviso dice que Ollama tarda (no que esté cerrado) y el modelo sigue cargándose para el siguiente intento.

### Requisitos para el hito Memoria (Letta)

La memoria persistente usa **Letta** (Docker) como almacén canónico, con embeddings **locales vía Ollama** (sin nube, sin API key) sobre el SDK oficial `@letta-ai/letta-client`. Ver [ADR 0017](docs/adr/0017-memoria-persistente-local-y-letta.md) y [ADR 0018](docs/adr/0018-letta-sdk-oficial-embeddings-ollama.md).

Para activarla:

1. **Descarga el modelo de embeddings** en Ollama (obligatorio — archival memory lo exige):

   ```bash
   ollama pull mxbai-embed-large
   ```

2. **Pon una password de Letta** en `.env` (la misma var configura el server y el cliente):

   ```bash
   LETTA_SERVER_PASSWORD=elige-una-cadena-secreta
   ```

3. **Arranca Letta** (servicio de larga vida, aparte de `npm run dev`):

   ```bash
   docker compose up -d letta
   ```

4. **Verifica** que responde:

   ```bash
   curl http://localhost:8283/v1/health/
   ```

Letta y Whisper se publican solo en esta máquina (`127.0.0.1`). `LETTA_BIND` y `WHISPER_BIND` los exponen a la red a sabiendas (Whisper no tiene autenticación). `docker compose up -d` a secas levanta solo Letta: Whisper tiene el perfil `stt` y arranca al nombrarlo (`docker compose up -d whisper`). La imagen de Letta está fijada por digest; antes de subirla, copia el volumen `letta_pgdata`.

El agente de Letta se **auto-provisiona** la primera vez que el `core-host` arranca con Letta arriba; su id se persiste en el WAL local (`./data/memory.db`). No hay que crearlo a mano ni pegar ids. El agente se crea con un `embedding_config` explícito hacia Ollama (ver `config/modules.config.yaml`, bloque `memory.letta`).

> **Embeddings**: la config apunta a la API OpenAI-compat de Ollama con `embedding_endpoint: http://host.docker.internal:11434/v1`. El sufijo `/v1` es **obligatorio** (sin él, Letta da `404 page not found` al embeber → 500 en cada turno). En Windows/macOS el contenedor llega al host por `host.docker.internal`, no `localhost`. Si cambias de modelo de embeddings, ajusta también `embedding_dim`. Esto funciona también contra un Letta que ya tengas corriendo, sin recrearlo.

> **Recall instantáneo**: Shiro pide a Ollama que mantenga 30 minutos el modelo con el que responde y clasifica. El de embeddings lo llama Letta y Ollama lo descarga tras ~5 min de inactividad, así que el primer recuerdo por parecido tras una pausa paga un _cold-start_ de varios segundos (no se pierde nada: lo reciente sale de la memoria local). Shiro hace un _warm-up_ del embedding al arrancar para que el recall semántico vaya fino desde el primer turno. Para recall siempre instantáneo aunque haya pausas, arranca Ollama con `OLLAMA_KEEP_ALIVE=-1` (mantiene los modelos cargados en memoria).

Si Letta no está corriendo, el companion **funciona igual**: los turnos se guardan en el WAL local (SQLite) y se drenan a Letta en cuanto vuelva. Cero turnos perdidos.

### Requisitos para el hito STT (Whisper)

La entrada de voz usa **faster-whisper** en un microservicio Python aparte (Docker). El cliente desktop captura PCM Int16 LE @ 16 kHz vía `AudioWorklet` y abre un WebSocket directo al microservicio (`ws://localhost:8765/stt`). El `core-host` no participa del audio. Ver [ADR 0019](docs/adr/0019-stt-faster-whisper-microservicio-python.md).

Para activarlo:

1. **Arranca el microservicio** (servicio de larga vida, aparte de `npm run dev`):

   ```bash
   docker compose up -d whisper
   ```

2. **Verifica** que cargó modelo y device:

   ```bash
   docker compose logs whisper --tail 20
   curl http://localhost:8765/health
   ```

   Deberías ver `device resuelto: cuda` (si tu Docker Desktop expone la GPU) o `cpu`.

3. **Hablar a Shiro**: en la pantalla de Conversación del desktop, mantén pulsado `Space` (o el botón del micro) y habla. Al soltar, la transcripción entra al chat como turno del usuario y Shiro responde. `Esc` la hace callar. Si Whisper está apagado, el micro sale tachado y Shiro lo dice; escribir sigue funcionando.

**Sin GPU**: el contenedor cae a CPU automáticamente y la latencia se multiplica (~2-4× tiempo real con `small` y `int8`). En `.env` pon `WHISPER_DEVICE=cpu` y `WHISPER_COMPUTE_TYPE=int8`; y comenta la sección `deploy: resources` del `docker-compose.yml` para que arranque sin pedir GPU.

**Tunings disponibles** (todos opcionales en `.env`, defaults en el compose):

| Variable                      | Default compose | Para qué                                                                                         |
| ----------------------------- | --------------- | ------------------------------------------------------------------------------------------------ |
| `WHISPER_MODEL`               | `small`         | Sube a `large-v3` cuando tengas Tensor Cores (RTX 2060+).                                        |
| `WHISPER_COMPUTE_TYPE`        | `int8`          | Con Tensor Cores cambia a `int8_float16` para ~2× speedup. En GPUs Pascal (GTX 10xx) usa `int8`. |
| `WHISPER_PARTIAL_INTERVAL_MS` | `2500`          | Cuánto tarda en emitir partials. Bajar gasta más CPU/GPU; subir te da subtítulos más lentos.     |
| `WHISPER_HOTWORDS`            | `Shiro`         | Palabras clave que el decoder boostea (separadas por espacios). Útil para nombres propios.       |

Ver `services/whisper/README.md` para detalles del microservicio.

### Requisitos para el hito TTS (ElevenLabs y cadena de voz)

La cadena de voz es configurable ([ADR 0034](docs/adr/0034-tts-gemini-voz-disenada.md)). Por defecto (`tts.active: ElevenLabsTTS`) usa **ElevenLabs** como primary y **SystemTTS** (voz del SO via `say.js`) como fallback. Con Gemini activada pasa a **Gemini → ElevenLabs → SystemTTS**: ver la [guía de Gemini](#voz-de-gemini-probarla-y-pasar-al-nivel-de-pago). Todos corren in-process en el `core-host` (no hay microservicio aparte — ver [ADR 0020](docs/adr/0020-tts-elevenlabs-systemtts-fallback-y-multidevice-diferido.md)).

Para activarlo:

1. **API key de ElevenLabs** en `.env` (raíz del repo, NO en `packages/core-host/.env`):

   ```bash
   ELEVENLABS_API_KEY=sk_xxxxxxxxxxxx
   ```

   Cuídate de:
   - El nombre exacto es `ELEVENLABS_API_KEY` (sin guión bajo entre "eleven" y "labs").
   - **Sin comillas** alrededor del valor.
   - **Sin espacios** alrededor del `=`.

   Si la key no está, el `core-host` arranca igual con un `WARN` esperado y todos los turnos salen por SystemTTS (voz nativa del OS).

2. **Voice ID** en `config/modules.config.yaml` (slot `tts.config.voice_id`):

   ```yaml
   tts:
     config:
       voice_id: '<id de tu voz de ElevenLabs>'
   ```

   El catálogo está en <https://elevenlabs.io/app/voice-library>. Filtra por idioma y estilo; copia el `voice_id` del detalle. Si tu voice fue diseñada (Voice Design / Voice Remix), está en "My Voices".

3. **(Linux solamente, opcional)** Instala `festival` o `espeak` para que el fallback SystemTTS funcione. En Windows y macOS no se requiere instalación extra (SAPI / NSSpeechSynthesizer son nativos).

**Cómo verificarlo en logs**:

```
[bootstrap] TTS cadena: tts:chain:tts:elevenlabs:<voice_id>→tts:system
```

Si la cadena dice `tts:chain:tts:elevenlabs:<voice_id>→tts:system`, todo cableado. Cuando hables con Shiro:

- Si oyes voz neuronal natural → ElevenLabs está activo.
- Si oyes voz sintética del SO (Microsoft Aria en Windows) → ElevenLabs cayó al fallback (revisa la API key).

**Tunings disponibles** (en `config/modules.config.yaml`, slot `tts.config`):

| Variable            | Default                  | Para qué                                                                    |
| ------------------- | ------------------------ | --------------------------------------------------------------------------- |
| `voice_id`          | `''` (vacío)             | Voz de ElevenLabs. Sin esto, el primary falla y cae a SystemTTS.            |
| `model_id`          | `eleven_multilingual_v2` | Modelo de ElevenLabs. `eleven_turbo_v2_5` para latencia más baja.           |
| `similarity_boost`  | `0.78`                   | 0-1. Más alto = más fiel a la voz elegida.                                  |
| `style`             | `0.15`                   | 0-1. Exageración. Bajo a propósito para Shiro (kuudere, no exagera).        |
| `use_speaker_boost` | `true`                   | Mejora la claridad sin tocar timbre.                                        |
| `default_stability` | `0.75`                   | Cuando no hay mapeo de emoción en `default.yaml` para una emoción concreta. |
| `timeout_ms`        | `30000`                  | Timeout HTTP. Frases cortas tardan <2s en GPU/Cloud; 30s deja margen.       |

El **`stability` por turno** lo lee el TTS del bloque `emotions:` del character YAML (`packages/core/src/character/characters/default.yaml`) en lugar de la config global — eso hace que la voz varíe entre emociones según el personaje. Gemini usa en su lugar `tts_style`, una frase de estilo en inglés por emoción (mismo bloque `emotions:`); si falta, no envía estilo.

**Ajustes de `GeminiTTS`** (solo con la cadena de Gemini activa; van en `tts.config`, y en `tts.providers.GeminiTTS` si es respaldo):

| Variable               | Default                | Para qué                                                                                               |
| ---------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `voice_id`             | —                      | Voz diseñada (`voice_…`); la da `npm run voices -- create`.                                            |
| `model_id`             | `gemini-3.8-flash-tts` | Modelo de voz. Una voz queda ligada al modelo con que se creó.                                         |
| `timeout_ms`           | `30000`                | Tiempo máximo por petición; pasado, la cadena sigue con el siguiente eslabón.                          |
| `monthly_warn_seconds` | `6000`                 | Aviso en el log al pasar estos segundos sintetizados en el mes (100 min). Solo cuenta lo que ve Shiro. |

**Cancelable mid-speech**: si interrumpes a Shiro (apretas el mic durante speaking, o tipeas Enter), el audio actual se corta y arranca el nuevo turno.

**Varios clientes**: hoy todos los clientes conectados reciben `tts:audio` y lo reproducen, salvo los que tengan el mute activo (cada uno lo guarda en `localStorage`). No hay lógica de «primer cliente». El enrutado por cliente de origen lo decide el `OutputRouter` de [ADR 0026 §6](docs/adr/0026-estacion-holografica-pepper-ghost-cliente-ligero.md), sin implementar.

### Voz de Gemini: probarla y pasar al nivel de pago

La voz de Shiro de [ADR 0034](docs/adr/0034-tts-gemini-voz-disenada.md) es una voz diseñada de Gemini. **No es la voz por defecto**: `tts.active` sigue en `ElevenLabsTTS` y se activa a mano, primero con el nivel gratuito para probar y después, si compensa, con el de pago.

#### A. Probarla con el nivel gratuito

1. **Clave**: créala en [Google AI Studio](https://aistudio.google.com/apikey) y ponla como `GEMINI_API_KEY=` en `.env` (raíz del repo), o pégala en **Sistema** → _Claves_ (modo empaquetado, y reinicia).
2. **Comprobar o crear la voz**: con la clave en el entorno, `npm run voices -- get <id>` muestra la voz y los días que le quedan (código de salida 1 si está caducada, no existe o le quedan menos de 30). Para no escribir la clave en la terminal: `node --env-file=.env scripts/gemini-voices.mjs get <id>`. Si no la tienes, `npm run voices -- create --yes` la crea con la receta del repo (consume cuota y puede sonar distinta; `--dry-run` solo enseña la petición). Guarda los clips de referencia de la prueba **fuera del repo y con copia**.
3. **Activarla en una copia local de la configuración**: copia `config/modules.config.yaml` a un archivo tuyo fuera del repo y, en la copia, sustituye el bloque `tts:` por el ejemplo comentado entre `EJEMPLO-GEMINI-INICIO` y `EJEMPLO-GEMINI-FIN` (Gemini activa, ElevenLabs y la voz del sistema detrás). Pon el `voice_id` de Gemini del paso 2 y el de ElevenLabs en `providers.ElevenLabsTTS`. Apunta a la copia con `SHIRO_MODULES_CONFIG=<ruta absoluta de la copia>` en `.env` y reinicia (`SHIRO_MODULES_CONFIG` vale para `npm run dev`). El log del arranque debe mostrar la cadena `TTS cadena: …` con Gemini primero.
4. **Qué esperar**: el nivel gratuito da unas **10 frases al día** (límite visto en una prueba real, no publicado por Google); sirve solo para desarrollo y pruebas. Al agotarse, la cadena sigue con ElevenLabs y luego con la voz del sistema. **Privacidad**: con una clave gratuita, Google usa lo que Shiro dice en voz alta para mejorar sus productos.
5. **Latencia**: en pruebas reales una frase corta tardó entre 3,5 y 4,2 s con Gemini, y alrededor de 1 s con ElevenLabs; es una medida, no una garantía.

#### B. Pasar al nivel de pago

Datos leídos en la documentación de Google el 2026-11-13; los nombres de pantalla están en inglés. Revísalos si Google cambia la interfaz.

1. **Alerta de presupuesto, ANTES de activar el pago.** La API de pago no tiene tope de gasto. Un presupuesto cuelga de una cuenta de facturación de Google Cloud: si no tienes ninguna, créala primero en Google Cloud Console → Billing, sin vincularla todavía al proyecto de la clave. Después, en Billing → _Budgets & alerts_ → _Create budget_ → _Alerts only_: periodo mensual, tu importe y umbrales del 50, 90 y 100 %. **Solo avisa por correo, no corta el gasto.** El tope _Monthly spend cap_ de la página _Spend_ de AI Studio sí limita, pero es experimental: Google admite sobrecostes por el retraso de los datos.
2. **Activar la facturación**: en AI Studio, página _API keys_ o _Projects_, localiza el proyecto de tu clave (columna _Billing Tier_ en _Free_) y pulsa _Set up billing_. Elige la cuenta de facturación del paso 1 (vincularla es lo que activa el pago); según el caso Google pide prepago (mínimo 5 USD) o cobra a fin de mes. El paso a _Tier 1_ suele ser inmediato, o tarda hasta unos 10 minutos. Con prepago, al llegar el saldo a 0 las peticiones fallan (HTTP 402) y la cadena sigue con ElevenLabs.
3. **La clave no cambia**: hereda el nivel de su proyecto. Comprueba el nivel en _Projects_ → _Billing Tier_.
4. **Probar una frase con la voz elegida.** Que la voz guardada siga sirviendo al activar el pago no está escrito en la documentación (es lo esperable, porque la voz vive en el proyecto): compruébalo con `npm run voices -- get <id>` y hablando con Shiro.
5. **Dejar la cadena fija**: pasa a `config/modules.config.yaml` el bloque de tres eslabones (`tts.active: GeminiTTS`, con la configuración de ElevenLabs, `voice_id` incluido, en `providers.ElevenLabsTTS`) y reinicia. Quita `SHIRO_MODULES_CONFIG` si usabas una copia.
6. **Probar los dos saltos**: sin `GEMINI_API_KEY` debe hablar ElevenLabs; sin red, la voz del sistema. Prueba ElevenLabs de vez en cuando para que el respaldo no se pudra.
7. **Medir una respuesta larga** y ajusta `timeout_ms` si la espera molesta: el peor caso en serie suma 30 s (Gemini) + 30 s (ElevenLabs) + 15 s (voz del sistema).
8. **Vigilar el gasto y la caducidad.** `monthly_warn_seconds` (por defecto 6000 s, 100 min) avisa en el log, pero solo ve lo que sintetiza Shiro, y su mes es en hora local: manda la alerta de Google (y no ve el límite de 10 peticiones al día del nivel gratuito).

**Qué cambia al pagar**: el contenido ya no lo usa Google para mejorar sus productos (en el nivel gratuito, sí), y el tope de unas 10 frases al día era del nivel gratuito; Google no publica los límites del nivel de pago para este modelo, míralos en la página de límites de AI Studio.

| Voz al mes                    | Hasta el 2026-12-31 | Desde el 2027-01-01 |
| ----------------------------- | ------------------- | ------------------- |
| 30 minutos                    | 0,41 USD            | 0,81 USD            |
| 100 minutos (el uso previsto) | 1,35 USD            | 2,70 USD            |
| 900 minutos (media hora/día)  | 12,15 USD           | 24,30 USD           |

El precio de `gemini-3.8-flash-tts` por millón de tokens es de 0,50 USD (texto) y 9 USD (audio) hasta el 2026-12-31, y de 1 USD y 18 USD desde el 2027-01-01; un segundo de audio son 25 tokens. Los textos suman céntimos.

**Caducidad de la voz**: una voz guardada dura un año (200 por proyecto). Google no documenta si el año cuenta desde la creación o desde el último uso; en la voz elegida se observó que usarla renovó la fecha, pero es una observación que Google puede cambiar, así que no cuentes con ello. La fecha vigente de tu voz la dice `npm run voices -- get <id>` (la elegida se creó el 2026-11-13); vigílala con el aviso del arranque (`Voz de Gemini …` en el log), el campo `geminiVoice` del informe de salud y `npm run voices -- get <id>`. Si pasa meses apagada, recréala antes con `npm run voices -- create --yes` y **escucha la nueva antes de cambiar el `voice_id`**.

### Requisitos para el hito Avatar Live2D

El avatar visual usa **`pixi-live2d-display-lipsyncpatch`** (fork mantenido de `pixi-live2d-display`, sobre **PixiJS v7**) renderizando el modelo dentro del componente `<Avatar>`. Si el SDK o el modelo no están instalados, `<Avatar>` cae al `<Orb>` (ADR 0009) automáticamente — el companion sigue 100% funcional sin avatar visual. La boca del modelo hace **lip-sync** con la voz del TTS. Ver [ADR 0021](docs/adr/0021-avatar-live2d-pixi-display-fallback-orbe.md). Live2D es uno de los motores del avatar ([ADR 0028](docs/adr/0028-avatar-motores-y-manifiesto.md)): `<Avatar>` prueba una lista de modelos en orden, primero el Live2D y después la [chibi por capas](#avatar-chibi-por-capas), y monta el primero que esté instalado.

> ⚠️ **Versión del Cubism Core: usa el SDK 4 (Core 4.2.2), NO el 5.** El Cubism Core que trae el "Cubism SDK for Web **5**" reporta versión **6.0.1** y **crashea el renderer** (`Cannot read properties of undefined (reading '0')` en `doDrawModel`) con `pixi-live2d-display-lipsyncpatch`. Usa el **Cubism SDK for Web 4** (release 4-r.x), cuyo Core es **4.2.2** y sí funciona. El Core está gitignored y cada dev baja el suyo, así que es fácil de equivocar — si ves ese crash, casi seguro tienes un Core demasiado nuevo.

**Lo propietario (no entra al repo)**:

1. **Cubism Core SDK Web** (`live2dcubismcore.js`, **versión 4.2.2**):
   - Baja el ZIP **"Cubism SDK for Web 4"** desde <https://www.live2d.com/sdk/download/web/> (sección de versiones anteriores / SDK 4).
   - Copia `Core/live2dcubismcore.js` a:

     ```
     packages/desktop/public/live2d/Core/live2dcubismcore.js
     ```

   - Confirma la versión en la consola del navegador al arrancar: debe decir `Live2D Cubism SDK Core Version 4.2.x`. Si dice `6.0.1`, es el Core del SDK 5 y crasheará.

2. **Modelo Hiyori** (placeholder hasta tener uno definitivo): viene dentro del mismo ZIP del SDK, en una carpeta `Resources/Hiyori/` (la ruta exacta varía por versión del SDK).
   - Copia la carpeta entera a:

     ```
     packages/desktop/public/live2d/models/Hiyori/
     ```

   - La estructura final dentro de `Hiyori/` debe contener al menos `Hiyori.model3.json`, `Hiyori.moc3`, `motions/*.motion3.json`, y las texturas (`Hiyori.2048/`).

**Verificación**: arranca el cliente desktop (`npm run dev -w @proyecto-shiro/desktop`). Si ves a Hiyori en lugar del orbe, todo está cableado; háblale y la boca se moverá con su voz. Si sigues viendo el orbe, abre la consola del navegador: un 404 en `/live2d/Core/...` o `/live2d/models/Hiyori/...` te dice qué falta; un crash de `doDrawModel` significa Core incompatible (ver el aviso de arriba).

**Tuneables** (en `config/modules.config.yaml`, slot `avatar.config`):

| Variable          | Default                                    | Para qué                                                                                                                           |
| ----------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `model_path`      | `/live2d/models/Hiyori/Hiyori.model3.json` | URL del `.model3.json`. Cámbialo cuando bajes el modelo definitivo de Shiro.                                                       |
| `cubism_core_url` | `/live2d/Core/live2dcubismcore.js`         | URL del Cubism Core JS (versión **4.2.2** — ver aviso arriba).                                                                     |
| `max_fps`         | `30`                                       | Cap del render. 30 para la GTX 1650; súbelo a 60 cuando haya una GPU con más VRAM.                                                 |
| `idle_animation`  | `false`                                    | Motions idle de cuerpo. **OFF por default**: tocan `ParamMouthOpenY` y compiten con el lip-sync. El modelo igual respira/parpadea. |
| `idle_expression` | `idle`                                     | Expresión por defecto. Para Hiyori se traduce a `default` via alias en el código.                                                  |

**Lip-sync** (ADR 0021 §5): la boca (`ParamMouthOpenY`) se mueve analizando con Web Audio API el mismo `HTMLAudioElement` que reproduce el TTS — cero coste de red y sincronización exacta. En mute no hay lip-sync (boca cerrada).

**Expresiones** (ADR 0021 §6): la cara refleja la emoción de la respuesta de Shiro (`llm:responded { emotion }`) interpolando parámetros faciales Cubism (`ParamMouthForm`, cejas, mejillas, ojos sonrientes). Hiyori no trae archivos `.exp3.json`, así que se usan parámetros directos; el seam para `model.expression()` queda listo en `expression-map.ts`. La _precisión_ de la emoción depende del LLM (Qwen 3b local clasifica mal; Claude o un modelo local mayor lo hacen mucho mejor) — el avatar refleja fielmente la emoción que recibe.

**Disonancia visual del placeholder**: Hiyori es expresiva y cute; Shiro es kuudere y reservada. Esta disonancia es **deuda explícita** hasta que llegue el modelo definitivo. El mapeo provisional `emoción Shiro → expresión Hiyori` vive en `packages/core/src/modules/avatar/hiyori-expression-aliases.ts` y desaparece cuando el modelo definitivo tenga expresiones alineadas con el YAML del personaje (`idle`, `smirk`, `thinking`, `annoyed`, `soft`).

### Avatar chibi por capas

Shiro tiene un segundo motor de avatar, más ligero que Live2D: una figura hecha de imágenes apiladas (cuerpo, ojos, boca, cejas, brillo) que se dibuja en un canvas 2D, sin SDK ni dependencias. Habla, parpadea, cambia de expresión con la emoción de la respuesta y mueve la mirada. Ver [ADR 0028](docs/adr/0028-avatar-motores-y-manifiesto.md) §4.

**Dónde va el modelo.** Un modelo es una carpeta con un `avatar.manifest.json` y sus imágenes:

```
packages/desktop/public/avatar/models/shiro-chibi/
├── avatar.manifest.json
└── assets/…
```

La carpeta `public/avatar/models/` no se versiona: las imágenes de Shiro salen del arte original del personaje. Se generan con los scripts de [`docs/design/chibi-prototype/`](docs/design/chibi-prototype/README.md), que también describe el formato del manifiesto.

**Probarlo sin las imágenes de Shiro.** El repo trae un modelo sintético (formas de color, sin arte del personaje) con el que se prueba el motor. Copia `assets/` y `avatar.manifest.json` de `docs/design/chibi-prototype/test-model/` a la carpeta de arriba. En bash:

```bash
mkdir -p packages/desktop/public/avatar/models/shiro-chibi
cp -r docs/design/chibi-prototype/test-model/assets \
      docs/design/chibi-prototype/test-model/avatar.manifest.json \
      packages/desktop/public/avatar/models/shiro-chibi/
```

**Qué modelo sale.** `<Avatar>` prueba los modelos en orden y monta el primero disponible: Live2D, después la chibi y, si no hay ninguno, el orbe. Con Hiyori instalada sale Hiyori; para ver la chibi, hoy hay que no tener el modelo Live2D en `public/live2d/models/`. Elegir modelo desde la app es el paso AV-3 de la [hoja de ruta](#roadmap).

**Si sale el orbe.** Abre la consola del navegador: el motor dice qué le pasa al modelo en una línea que empieza por `[Avatar]` (una imagen que falta, una que no mide lo que dice el manifiesto, o un campo del manifiesto que no vale). Si no dice nada, es que no encontró el manifiesto. Un modelo es todo o nada: con una sola imagen mal, no se muestra.

## Scripts disponibles (desde la raíz)

| Comando                                         | Descripción                                                 |
| ----------------------------------------------- | ----------------------------------------------------------- |
| `npm run build`                                 | Compila todos los workspaces (`tsc` por paquete)            |
| `npm run typecheck`                             | Verifica tipos en todos los paquetes                        |
| `npm test`                                      | Ejecuta tests vía Vitest workspace                          |
| `npm run test:watch`                            | Tests en modo watch                                         |
| `npm run test:coverage`                         | Tests con reporte de cobertura                              |
| `npm run test:coverage -w @proyecto-shiro/core` | Cobertura de core con sus umbrales (lo que aplica el CI)    |
| `npm run lint`                                  | Lintea todo el monorepo con ESLint                          |
| `npm run lint:fix`                              | Lintea y arregla lo automatizable                           |
| `npm run format`                                | Formatea con Prettier (todos los paquetes)                  |
| `npm run format:check`                          | Verifica formato sin escribir (lo que usa el CI)            |
| `npm run verify`                                | Todos los checks del CI, en orden                           |
| `npm run test:scripts`                          | Tests de los scripts de la raíz (`node --test`)             |
| `npm run audit:prod`                            | Audit de producción: falla con high o critical              |
| `npm run backup`                                | Copia de seguridad de la memoria ([RESTORE.md](RESTORE.md)) |
| `npm run backup:check`                          | Ensayo de restauración de una copia                         |
| `npm run backup:restore`                        | Restaura una copia (sin `-Yes` solo dice lo que haría)      |
| `npm run reindex-memory`                        | Prepara la memoria local para volver a llenar Letta         |
| `npm run twitch:login`                          | Da de alta la cuenta de Shiro para leer el chat de Twitch   |
| `npm run agents:sync`                           | Regenera AGENTS.md desde los bloques de CLAUDE.md           |
| `npm run agents:check`                          | Falla si AGENTS.md no coincide con CLAUDE.md                |

Para ejecutar un script solo en un paquete:

```bash
npm run typecheck -w @proyecto-shiro/core
npx vitest run --project core
```

Los paquetes no tienen script `test` propio; los proyectos de Vitest son
`core`, `core-host` y `desktop`. El typecheck de `core-host` y `desktop`
necesita `packages/core/dist`: compila core antes.

## Cómo correr los tests y checks

Hay dos niveles de prueba: los **checks automáticos** (lo que valida el
CI) y la **verificación manual** de cambios con UI o I/O real.

### 1. Checks automáticos — antes de cada push

Un solo comando ejecuta los mismos pasos que corre el CI, en el mismo
orden, y se detiene en el primero que falla. Si falla, **no pushees**:
arregla primero.

```bash
npm run verify
```

Por dentro son estos ocho pasos, que también puedes lanzar sueltos:

```bash
npm run build -w @proyecto-shiro/core   # tipos de core para el resto (dist no se versiona)
npm run format:check   # formato (Prettier)
npm run lint           # ESLint en todo el monorepo
npm run typecheck      # TypeScript en core, core-host y desktop
npm test               # Vitest — toda la suite
npm run build          # compila los tres paquetes
npm run test:scripts   # tests de los scripts de la raíz (node --test)
npm run agents:check   # AGENTS.md coincide con lo que genera CLAUDE.md (si no: npm run agents:sync)
```

El CI ejecuta además `npm run audit:prod`, que falla si una dependencia de
producción tiene un aviso `high` o `critical` sin una excepción vigente en
`scripts/audit-exceptions.json`. Necesita red, por eso no forma parte de
`verify`. También aplica la cobertura de core
(`npm run test:coverage -w @proyecto-shiro/core`: falla por debajo de 80 % de
líneas, funciones y sentencias, o de 75 % de ramas) y repite `verify` en
Windows en el job `verify-windows`, obligatorio para fusionar desde el 2026-11-28.

Atajo para arreglar formato y lint automáticamente antes de revisar:

```bash
npm run format         # reescribe con Prettier
npm run lint:fix       # arregla lo que ESLint pueda solo
```

### 2. Correr un solo test (iterar rápido)

`npm test` corre todo (~45 s). Para enfocarte en un archivo, filtra por
nombre (substring del path del test):

```bash
npm test -- system-health     # solo el healthcheck del sistema
npm test -- useTtsPlayback     # solo el hook de reproducción TTS
npm test -- local-memory       # solo el WAL de memoria
```

Modo watch (re-corre al guardar — ideal mientras desarrollas):

```bash
npm run test:watch
```

Cobertura (qué líneas tocan los tests):

```bash
npm run test:coverage
```

### 3. Verificación manual (UI + servicios reales)

Los tests automáticos cubren la lógica, pero lo que renderiza el
navegador o depende de servicios externos (LLM, voz, avatar) se prueba
levantando la app. WebGL y el audio real no corren en jsdom, así que el
render del avatar, el lip-sync y el wizard de salud se verifican a mano:

```bash
# Las dos partes a la vez (server + cliente)
npm run dev
```

Luego en el navegador (`http://localhost:5173`):

- **Sistema** → _Estado_ muestra qué servicios (Ollama, Letta, Whisper)
  están arriba, con el comando para levantar lo que falte; el botón
  "rechequear" repite el chequeo. _Claves_ dice qué API keys están
  presentes.
- **Conversación** → escribe o habla (push-to-talk con `Space`) y
  confirma que Shiro responde, el avatar mueve la boca y cambia de
  expresión.

Para probarlo ya como **binario nativo** (Tauri lanza el sidecar solo),
ver la sección [Arrancar la app como binario nativo](#arrancar-la-app-como-binario-nativo-tauri).

## Estructura del monorepo

```
proyecto-shiro/
├── packages/
│   ├── core/                       ← @proyecto-shiro/core (cerebro headless, browser-safe + entry Node)
│   │   ├── src/
│   │   │   ├── core/               ← EventBus, Orchestrator, ModuleLoader, Logger, transports
│   │   │   ├── config/             ← Schemas zod + ConfigLoader
│   │   │   ├── interfaces/         ← Contratos: ILLMModule, ITTSModule, etc.
│   │   │   ├── modules/            ← Implementaciones (stt, tts, llm, memory, avatar, router)
│   │   │   ├── plugins/            ← Features futuras (IoT, devices, etc.)
│   │   │   ├── character/          ← Definiciones de personaje YAML
│   │   │   └── types/              ← Emotion, EventMap
│   │   ├── tests/                  ← Unit + integration
│   │   └── …
│   │
│   ├── core-host/                  ← @proyecto-shiro/core-host (server Node, ADR 0012)
│   │   ├── src/                    ← Bootstrap del Orchestrator + servidor WebSocket
│   │   └── …
│   │
│   └── desktop/                    ← @proyecto-shiro/desktop (cliente Vite+React)
│       ├── src/                    ← React app: orbe + tres destinos + tema «Shiro»
│       └── …
│
├── config/                         ← YAML editable (módulos activos, dispositivos)
│   ├── modules.config.yaml
│   └── devices.config.yaml
│
├── services/whisper/               ← Microservicio STT (Python + faster-whisper, ADR 0019)
├── docker-compose.yml              ← Letta y Whisper
│
├── docs/
│   ├── architecture.md             ← Arquitectura viva (fuente de verdad actual)
│   ├── adr/                        ← Architecture Decision Records (0001…)
│   ├── estacion-holografica.md     ← Plan de la estación holográfica
│   ├── security-review-2026-07.md  ← Revisión de seguridad y tabla viva SEC-xx
│   ├── revision-estado-2026-11.md  ← Revisión del estado (+ su anexo con las fichas)
│   ├── plan-mejora-2026-11.md      ← Plan de mejora
│   ├── design/                     ← Biblia del personaje y diseño
│   └── design-mockup/              ← Bundle de Claude Design (referencia, no código)
│
├── .github/workflows/              ← CI
├── tsconfig.base.json              ← Config TypeScript compartido
├── vitest.workspace.ts             ← Orquestador Vitest para todos los paquetes
├── eslint.config.js                ← Flat config para todo el monorepo
└── package.json                    ← workspaces: ["packages/*"]
```

### ¿Por qué monorepo?

Permite que el **cerebro (`core`) corra como servicio independiente** y múltiples
clientes (desktop, móvil futuro, Arduino bridge, etc.) lo consuman. Cada paquete
tiene su propio `package.json` con dependencias específicas, pero comparten
tooling (TS, ESLint, Prettier, Vitest) desde la raíz. Ver
[ADR 0002](docs/adr/0002-monorepo-npm-workspaces.md).

Futuros paquetes previstos: `@proyecto-shiro/mobile`, `@proyecto-shiro/arduino-bridge`,
`@proyecto-shiro/iot-bridge` y `@proyecto-shiro/station` (cliente de la estación
holográfica, ver [`docs/estacion-holografica.md`](docs/estacion-holografica.md)). Todos consumirán el `core` vía interfaces y se
conectarán al `core-host` por WebSocket (mismo patrón que el cliente desktop).

## Configuración

Los módulos activos se eligen en [config/modules.config.yaml](config/modules.config.yaml).
Cambiar de proveedor (p.ej. ElevenLabs → SystemTTS) es una sola línea. Ver
[ADR 0006](docs/adr/0006-config-validation-zod.md) sobre validación con zod.

El mismo archivo lleva la tabla de precios con la que se estima el gasto
(`usage.prices`, por modelo y por proveedor de voz, con la fecha en que se
comprobaron en `checked_on`) y el tope mensual de los turnos que empiece Shiro
(`initiative.monthly_cap_usd`, 10 USD por defecto). La app enseña en la
cabecera el gasto estimado del mes y lo que llevan esos turnos frente al tope.
Los precios se mantienen al día a mano: es una estimación, y la factura del
proveedor es la que vale. El precio de un modelo se busca por su nombre exacto
y, si no está, por el prefijo más largo de la tabla; una llamada de pago que
se queda sin precio se cuenta aparte y la etiqueta lo marca con un asterisco.
Ver el §9 del [ADR 0036](docs/adr/0036-turnos-propios-e-iniciativa.md).

El bloque `initiative` decide también cuánto habla Shiro sin que le escriban
(§7 y §8 del mismo ADR): `level` (`off`, `low`, `normal` o `high`; `off` por
defecto), `voice` (qué modelo escribe esos turnos: `cloud` o `local`) y un
ajuste fino opcional (`min_interval_minutes` y `kinds`). El nivel del archivo
es el valor inicial: el que se elija en la app, en Sistema → Módulos y ajustes, se
guarda con la memoria local y manda sobre él. El bloque se valida entero al
arrancar: con una clave que no existe o un valor fuera de la lista, el
servidor no arranca y dice qué falla.

Con un nivel distinto de `off`, Shiro habla primero (§3, §5 y §6):

- **Saluda al abrir la app**, en cualquier nivel: una vez por arranque del
  servidor, o tras `greeting_after_minutes` sin ningún cliente (240).
- **Saluda al volver**, en `normal` y `high`: cuando la ventana vuelve a
  verse tras `return_after_minutes` sin verse o sin conexión (30).
- **Comenta un silencio largo**, en `normal` y `high`: cuando pasa el
  intervalo del nivel (60 minutos en `normal`, 20 en `high`) sin ningún
  turno, tuyo o suyo. Antes pregunta a un modelo si merece la pena: `judge` dice a
  cuál (`local`, por defecto; `cloud`; o `none`, que se salta la pregunta)
  y `judge_timeout_seconds`, cuánto se le espera (30). Con `local` hace
  falta Ollama en marcha: si no contesta, Shiro no comenta los silencios.
- **Opina sobre lo que hablabais**, en `normal` y `high`: cuando la
  conversación lleva `opinion_after_minutes` parada (10) desde que te
  contestó. Antes hace al mismo modelo otra pregunta: si tiene algo propio
  que decir. Hay una oportunidad por pausa.
- **Te propone un descanso**, en `normal` y `high`: cuando llevas
  `break_after_minutes` seguidos con la app a la vista (120). Si dejas de
  verla 5 minutos o más (`break_rest_minutes`), la cuenta empieza de nuevo.
- **Propone mirar qué le falla**, en `normal` y `high`: cuando en la última
  hora han fallado `improve_after_failures` turnos tuyos (3), también si
  acabaron saliendo por el modelo local. Solo lo dice: no puede arreglarlo
  ni empezar nada por su cuenta.

Calla si no estás delante, si tienes un mensaje a medias, si ya suena una voz
o si la voz está silenciada. Entre dos intentos deja pasar el intervalo del
nivel. Ese intervalo, también el del silencio, se duplica con cada cosa que
dice por su cuenta y se queda sin respuesta; tras tres seguidas, espera a que
digas algo. Lo que no puede decir en el momento no lo
guarda para después; el descanso y lo que falla los vuelve a mirar mientras
sigan siendo verdad. Cada tipo se apaga por separado en `initiative.kinds`.
Falta probarlo con la app real: ver los pasos IN-5 e IN-9 del
[plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

Los **recordatorios y temporizadores** son otra cosa: los pides tú, así que
Shiro los dice siempre, también con la iniciativa en `off`:

- Se crean, se consultan y se cancelan hablando («recuérdame sacar la pizza
  en veinte minutos», «pon un temporizador de cinco minutos», «¿qué
  recordatorios tengo?», «cancela el recordatorio de la pizza»). Los apunta
  el modelo de la nube: hace falta su clave. Van allí seguro los mensajes
  con palabras como «recuérdame», «recordatorio», «temporizador», «alarma»
  o «avísame»; el resto lo decide el router. Si el turno se queda en el
  modelo local, Shiro no puede apuntarlo aunque diga que sí.
- Se guardan con la memoria local y sobreviven al reinicio. Caben 100, a un
  año vista como mucho.
- Se dicen a su hora. Si hay un turno en curso, suena la voz o tienes un
  mensaje a medias, en cuanto acabe. Con la voz silenciada salen solo como
  texto.
- Si la ventana no estaba a la vista, Shiro lo dice igual y lo repite una
  vez cuando vuelvas. Si la app estaba cerrada, lo dice al abrirla. Lo que
  no pudo decirse caduca: al día, a la semana o al mes de su hora, según la
  importancia que el modelo le puso.
- Si no estabas delante (la ventana no estaba a la vista o, con el sentido
  del equipo encendido, llevabas un rato sin tocarlo), además puede avisarte
  con una **notificación del sistema**. Viene sin activar: se activa en cada
  copia de la app, en Sistema → Módulos y ajustes → Avisos, que pide el permiso, dice si está
  bloqueado y deja probar una. De partida salen así los recordatorios de
  importancia normal o alta. La importancia mínima, y si la notificación
  lleva el texto o solo dice que hay un recordatorio, se eligen en el bloque
  `notices:` de `config/modules.config.yaml`. La enseña la app: con la app
  cerrada no hay notificación, y el recordatorio se dice al abrirla, como
  antes. Con un modo público puesto no sale ninguna. **En un directo sin el
  modo público puesto, la notificación puede verse en pantalla** con lo que
  pediste recordar: pon antes el modo «En directo» o `show_text: false`.
- Con el tope de gasto alcanzado se siguen diciendo, sin gastar: un texto
  fijo («Recordatorio: …») con la voz del sistema, si está.
- Vaciar la memoria desde Sistema borra también los recordatorios de ese
  periodo.

Falta probarlo con la app real: ver los pasos IN-6 y SE-2 del
[plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

Los **apuntes** son lo que Shiro se guarda para recordar o retomar contigo:
temas que quedaron a medias y fechas (bloque `notes`,
[ADR 0037](docs/adr/0037-memoria-con-tipos-y-ambitos.md)):

- Los escribe un **repaso** de la conversación, no el turno: tras
  `review_after_minutes` sin ningún turno (10), y al arrancar, un modelo lee
  lo que no ha leído, hasta 40 mensajes, y propone qué apuntar, qué corregir
  y qué cerrar. El servidor valida cada cambio. Caben 50 apuntes abiertos, de
  una línea cada uno.
- `reviewer` dice qué modelo repasa: `cloud` (por defecto), `local` o
  `none`, que lo apaga. **Con `cloud`, cada repaso manda esos mensajes al
  proveedor del modelo, también los de turnos que contestó el modelo local.**
  Con `local` no salen del equipo y hace falta Ollama en marcha.
- Funciona también con la iniciativa en `off`: apuntar no es hablar. Su
  gasto cuenta para el tope mensual de Shiro
  (`initiative.monthly_cap_usd`); con el tope alcanzado, o si el gasto no se
  puede calcular, no hay repaso en la nube.
- Tus turnos llevan hasta cinco apuntes abiertos en el contexto, para que
  Shiro los tenga presentes.
- **Los saca por su cuenta** con la iniciativa en `normal` o `high`: cuando
  ya había ocasión de hablar (al abrir la app, al volver o tras un silencio
  largo) y a un apunte le toca, el turno se abre por ese apunte en vez de por
  el motivo de siempre. No habla más a menudo por tener apuntes.
  - Una **fecha** sale el día que es y, hasta dos días después, como «¿cómo
    salió?». Un **tema** sale cuando llega su «no antes del» o, si no lo
    lleva, tras 12 horas sin cambios; dos veces como mucho, con tres días
    entre una y otra.
  - Antes pregunta al modelo de `initiative.judge` si sigue viniendo a
    cuento. Un «no», o un turno en el que Shiro decide callar, deja ese
    apunte para el día siguiente. Si ese modelo no contesta, el apunte no se
    aplaza: el saludo y la vuelta salen como siempre y el silencio no dice
    nada.
  - Lo que no puede decir en el momento no se pierde: el apunte sigue abierto
    y lo mira en la siguiente ocasión.
  - `initiative.kinds` enciende o apaga las fechas (`date`) y los temas
    (`topic`) por separado, también en `low`, donde saldrían al abrir la
    app. Hace falta encendida además la ocasión en la que saldrían.
- Se ven en Sistema → Módulos y ajustes → Apuntes, donde puedes borrarlos de uno en uno. Vaciar la
  memoria borra también los de ese periodo.
- Caducan solos: una fecha vale su día y los dos siguientes (una anual salta
  al año que viene) y un tema se descarta a los 30 días sin cambios
  (contados desde su «no antes del», si lo lleva y es posterior), o a los
  tres días de que Shiro lo sacara por segunda vez sin que haya cambiado.

Probado con el modelo de la nube sobre conversaciones y apuntes inventados;
falta probarlo con la app real: ver los pasos ME-2 y ME-3 del
[plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

El **modo de actividad** le dice a Shiro qué estás haciendo: nada especial,
jugando o en directo. Se pone en Sistema → Módulos y ajustes y se ve en una
etiqueta de la cabecera
([ADR 0037](docs/adr/0037-memoria-con-tipos-y-ambitos.md) §6):

- Jugando o en directo, Shiro no empieza a hablar por su cuenta. Si le
  hablas, contesta.
- **«En directo» es un modo público.** Lo que habléis va a una **memoria
  pública** aparte (`memory-public.db`, con su propio agente de Letta), y
  esos turnos no llevan tu memoria privada, ni tus apuntes, ni
  herramientas. Los recordatorios esperan a que lo quites y, mientras
  tanto, la memoria no se puede vaciar.
- Al ponerlo, el servidor corta primero lo privado que esté en marcha, y la
  app vacía el chat, deja de enseñar los apuntes y calla la voz. Al
  quitarlo vuelve tu conversación privada, con lo público dentro: en
  privado Shiro sí recuerda lo que se dijo en público. **Quitarlo pide
  confirmación**, porque vuelve a enseñar tu conversación privada: si
  retransmites la pantalla, no lo quites en directo.
- El modo se guarda: si cierras Shiro en directo, arranca en directo.
- Qué modos son públicos se elige en `modules.memory.config.public.modes`
  (de partida, solo `streaming`).
- `npm run backup` copia las dos memorias ([RESTORE.md](RESTORE.md)).
- Al actualizar, el primer arranque crea `memory-public.db` al lado de
  `memory.db` y, con Letta en marcha, un agente más.

Falta probarlo con la app real: ver el paso ME-4 del
[plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

Los **sentidos** son fuentes de fuera de la app de las que Shiro lee hechos
(bloque `senses`, [ADR 0038](docs/adr/0038-sentidos-fuentes-de-hechos.md)).
Vienen apagados y se encienden solo en el archivo: Sistema → Módulos y ajustes → Sentidos enseña
cómo va cada uno, sin poder cambiarlo. El primero es **el equipo**
(`senses.computer`, solo Windows):

- **Lee qué programa tienes delante y cuánto llevas sin tocar el teclado ni
  el ratón.** Nada más: ni el título de la ventana, ni lo que hay en ella, ni
  qué pulsas. Al programa lo llama como diga tu tabla `programs`: el
  ejecutable, el nombre que Shiro dice y su clase (`work`, `game`, `call`,
  `video` u `other`). Lo que no esté en ella es «otro programa», sin nombre.
  El archivo trae una tabla de partida: amplíala con los tuyos.
- **Un rato sin tocar el equipo cuenta como no estar delante**
  (`idle_after_minutes`, 5), aunque la ventana de la app se vea: Shiro calla
  y, cuando vuelves a tocarlo, puede saludarte. No te da por ausente si
  acabas de hablarle, ni con una llamada, un vídeo o un juego delante. Con un
  vídeo o una llamada dentro de un navegador sí: pon ese navegador como
  `video` o `call`, o sube el ajuste.
- **Con una llamada delante no empieza a hablar por su cuenta.** Los
  recordatorios se dicen igual.
- **El programa y ese rato entran en lo que Shiro sabe del momento**: en tus
  turnos privados, en los que empieza ella y en la pregunta que hace antes
  de hablar. **Si contesta el modelo de la nube, salen hacia su proveedor.**
  Con `in_context: false` no llegan a ningún modelo y el sentido sirve solo
  para lo anterior.
- **Con un modo público puesto** no entran en ningún turno ni se enseñan en
  la app: Sistema solo dice si el sentido funciona.
- No añade ningún disparo nuevo: cambia cuándo calla Shiro, cuándo te da por
  ausente (y con ello el saludo de vuelta y el descanso) y qué sabe.
- **Con el binario instalado todavía no funciona**: solo con `npm run dev`.
  Si no puede leer, Sistema lo dice y todo sigue como sin él.

Falta probarlo con la app real: ver el paso SE-1 del
[plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

Hay dos sentidos más, también apagados y solo para Windows. Miran el audio
del equipo como el mezclador de volumen: qué programas suenan y cuáles
tienen un micrófono abierto. No graban ni escuchan: de lo que suena miran
solo el nivel de cada programa, y del micrófono, solo quién lo tiene
abierto. No salen a la red y no piden ninguna cuenta.

- **La música** (`senses.music`): si suena y en qué reproductor de tu tabla
  `players` (de partida, solo Spotify). No sabe qué canción es. Tras una
  pausa tarda hasta medio minuto en darla por parada. Un navegador en la
  tabla cuenta como música todo lo que suene en él, también un vídeo. Solo
  sirve para que Shiro lo sepa: entra en lo que sabe del momento, como el
  programa de delante.
- **Discord** (`senses.discord`): si estás en una llamada, mirando si el
  programa de Discord tiene un micrófono abierto. No sabe con quién hablas
  ni en qué canal. En una llamada Shiro no empieza a hablar por su cuenta,
  esté Discord delante o no (los recordatorios se dicen igual), y no tocar
  el equipo no cuenta como haberte ido. También entra en lo que Shiro sabe
  del momento. No ve Discord abierto en un navegador, y la página de
  ajustes de voz de Discord cuenta como llamada mientras está abierta. Con
  él encendido puedes poner Discord como `other` en la tabla del equipo,
  que de partida lo cuenta como llamada siempre que está delante.

Los dos preguntan cada 10 segundos (`every_seconds`, mínimo 5). Como el del
equipo: **si contesta el modelo de la nube, lo que saben sale hacia su
proveedor**, salvo con `in_context: false`; con un modo público puesto no
entran en ningún turno ni se enseñan en la app; y todavía no funcionan con
el binario instalado. Falta probarlos con la app real, y con música y una
llamada de verdad: ver el paso SE-3 del
[plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

Los **directos** ([ADR 0039](docs/adr/0039-directos-shiro-en-publico.md))
empiezan por mirar. Por ahora (paso D-1) Shiro sabe si emites y cuenta los
mensajes del chat: no dice ni hace nada en público. Son dos piezas, las dos
apagadas, que se encienden solo en el archivo:

- **OBS** (`senses.obs`): si estás emitiendo, qué escena se ve y, si le das
  el nombre de la fuente de audio, si la voz de Shiro está silenciada. Lee
  del servidor WebSocket que OBS trae de serie (en OBS: Tools → WebSocket
  Server Settings), solo en tu equipo, y solo pregunta: no le manda ninguna
  orden. Su contraseña va en `OBS_WEBSOCKET_PASSWORD`, en el `.env` o en
  `secrets.env`. A las escenas las llama como diga tu tabla `scenes`. Es un
  sentido público, porque lo que sabe ya lo ve quien mira el directo: que
  emites y la escena entran también en los turnos públicos (salvo con
  `in_context: false`), y la app lo enseña con un modo público puesto. Lo
  de la voz silenciada solo se ve en la app: no llega al modelo.
- **El chat de Twitch** (`live.enabled` y `live.twitch.enabled`, con tu
  canal en `live.twitch.channel`): se conecta mientras tienes puesto un modo
  público y cuenta cuántos mensajes llegan por minuto. **Lo que se dice no
  se guarda:** el texto del chat no llega a un modelo, a la memoria ni al
  registro. Tampoco escribe.

Shiro entra al chat con **una cuenta de Twitch propia**, no con la tuya.
Para darla de alta, una vez:

1. Crea la cuenta de Twitch de Shiro.
2. En la [consola de desarrolladores de Twitch](https://dev.twitch.tv/console/apps),
   registra una aplicación de tipo público (sin clave) y copia su
   identificador de cliente, que no es un secreto. Si te pide una dirección
   de redirección, vale `http://localhost`: no se usa.
3. En una terminal: `npm run twitch:login -- --client-id <identificador>`.
   Abre la dirección que imprime y confírmalo **con la cuenta de Shiro**,
   mejor en una ventana privada.

El permiso es solo para leer el chat. Queda en
`packages/core-host/twitch-tokens.json`, fuera del repositorio y de la copia
de seguridad, y el servidor lo renueva solo. Tras un mes sin usarlo hay que
repetir el alta. Borrar el archivo deja al servidor sin permiso; para
retirarlo también en Twitch, desconecta la aplicación en los ajustes de la
cuenta de Shiro.

Sistema → Módulos y ajustes → Directo enseña cómo va: lo que dice OBS, si el chat está conectado y
sus mensajes por minuto. Si OBS emite y no has puesto un modo público, la
cabecera lo avisa; el modo lo sigues poniendo tú. Falta probarlo con un OBS
y un Twitch de verdad, y con el binario instalado: ver el paso D-1 del
[plan](docs/plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

El personaje se define en
[packages/core/src/character/characters/default.yaml](packages/core/src/character/characters/default.yaml).
La identidad visual y el tono del personaje están en la
[biblia del personaje](docs/design/shiro-character-bible.md).

## Flujo de trabajo

- `develop` → única rama de integración (rama por defecto). Todo entra por **Pull Request** pequeño hacia `develop`; nadie pushea directo, y la rama se borra al fusionar.
- Versiones: tags `vX.Y.Z` sobre `develop`.
- `main` no es una rama «estable»: solo avanza al publicar un tag. Hoy va unos 260 commits por detrás de `develop` porque aún no se ha publicado ninguna versión.
- `feat/<nombre>/<tarea>` → trabajo individual.
- Sin issue tracker: el seguimiento es la tabla [Roadmap](#roadmap), las casillas del plan de mejora y la tabla SEC-xx de la revisión de seguridad. Detalle en [ADR 0029](docs/adr/0029-proceso-de-mantenimiento-de-una-persona.md).

Convenciones de commit: `feat:`, `fix:`, `test:`, `docs:`, `refac:`, `chore:`, `ci:`.

## Avisos sobre dependencias propietarias

### Live2D Cubism SDK Web

El **Cubism Core** (`live2dcubismcore.js`) es propietario y **NO se commitea
al repo**. Cada desarrollador lo descarga manualmente desde
https://www.live2d.com/sdk/download/web/ (**SDK for Web 4**, Core **4.2.2** —
el del SDK 5 crashea el renderer). Instrucciones detalladas y la ruta exacta en
[Requisitos para el hito Avatar Live2D](#requisitos-para-el-hito-avatar-live2d).

### Modelos de avatar

Los archivos `.moc3` / `.model3.json` descargados de Booth.pm u otras
fuentes están sujetos a las licencias de sus respectivos autores. **No
los commitees** salvo que tengas autorización explícita.

Lo mismo vale para las imágenes de la chibi por capas: salen del arte
original del personaje y van en `packages/desktop/public/avatar/models/`,
que git ignora.

### API keys

Toda credencial (ANTHROPIC_API_KEY, ELEVENLABS_API_KEY, GEMINI_API_KEY) va en `.env`,
nunca hardcodeada en el código ni commiteada. Plantilla en `.env.example`.

### Seguridad

Modelo de amenaza actual: **local, un solo usuario**. El bus y `/audio`
escuchan solo en `127.0.0.1` salvo `SHIRO_BIND_HOST` y rechazan un `Origin`
ajeno, pero todavía sin token; Whisper y Letta siguen escuchando en todas las
interfaces. La decisión vigente es
[ADR 0027](docs/adr/0027-autenticacion-token-bus-stt-multicliente.md) (token,
bind a `127.0.0.1` y Origin), Accepted y **en curso** (ver su enmienda del
2026-11-13); sustituyó al
[ADR 0025](docs/adr/0025-modelo-de-confianza-local-y-superficie-de-red.md),
que nunca se implementó. El estado de cada hallazgo vive en la tabla SEC-xx de
[`docs/security-review-2026-07.md`](docs/security-review-2026-07.md).

## Licencia

Por definir. Proyecto personal por ahora.
