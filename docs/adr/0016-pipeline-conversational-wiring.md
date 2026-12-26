# ADR 0016: Wiring del pipeline conversacional — función en `core-host`

- **Status**: Accepted
- **Fecha**: 2026-05-28
- **Decidido por**: Pipelol0723

## Contexto

Hasta PR 6 los módulos LLM/Router/STT/TTS/Memory existen pero **nadie los invoca**. El bootstrap los instancia con `Orchestrator.init()` y los deja ahí; el flujo conversacional real (cliente emite `user:message` → algo decide tier → algo llama al LLM → algo emite `llm:responded` con la respuesta) **no está cableado**.

Hasta PR 6, el `wireMockConversationFlow` simulaba ese flujo con respuestas canned:

```typescript
// PR 3 — core-host/src/mocks/mock-conversation-flow.ts
bus.on('user:message', async (payload) => {
  await bus.emit('router:routed', { tier: 'local', ... });
  await bus.emit('llm:responded', { text: 'respuesta canned', ... });
  await bus.emit('tts:audio-ended', ...);
});
```

PR 7 reemplaza eso por el wiring real. La pregunta: **dónde vive ese wiring**.

## Decisión

**Función en `packages/core-host/`: `wireConversationFlow({ bus, modules, systemPrompt })`.** Misma forma que el mock que reemplaza.

```typescript
// packages/core-host/src/pipeline/conversation-flow.ts
export function wireConversationFlow(options: {
  bus: IEventBus<EventMap>;
  modules: LoadedModules;
  systemPrompt: string;
  logger: Logger;
}): () => void {
  return bus.on('user:message', async (payload) => {
    const startTime = Date.now();
    try {
      // 1. Router decide tier
      const tier = await modules.router.route({
        text: payload.text,
        userId: payload.userId,
      });
      await bus.emit('router:routed', { tier, userId: payload.userId });

      // 2. LLM correspondiente responde
      const llm = tier === 'local' ? modules.llmLocal : modules.llmCloud;
      const response = await llm.generate({
        text: payload.text,
        systemPrompt,
        userId: payload.userId,
      });

      // 3. Emite la respuesta tipada
      await bus.emit('llm:responded', {
        text: response.text,
        emotion: response.emotion,
        userId: payload.userId,
        tier,
        latencyMs: Date.now() - startTime,
      });

      // 4. (Transitional) Simula fin de TTS para que la UI no quede colgada
      //    en estado "hablando". Se elimina cuando llegue el TTS real.
      await emitSimulatedTTSEnd(bus, response.text, payload.userId);
    } catch (err) {
      // Fallback: respuesta de error visible al usuario
      await emitFallbackResponse(bus, payload, err, startTime);
    }
  });
}
```

### Por qué `core-host`, no `Orchestrator`

El `Orchestrator` vive en `packages/core/` y es deliberadamente agnóstico al uso. Carga módulos, emite `bus:ready`, expone `getModules()`. **No sabe qué es una "conversación"** — solo gestiona ciclos de vida.

El pipeline es una decisión específica del companion ("user:message → router → LLM → llm:responded"). Otro consumidor del Orchestrator (un robot autónomo, un sistema headless de batch) tendría su propio pipeline. Forzar a Orchestrator a conocer este flujo lo acopla a chat semantics.

Manteniendo el wiring fuera del Orchestrator:

- Cada modo de uso (chat vs batch vs robot) declara su propio `wireXxxFlow()`.
- El `Orchestrator` sigue puro: cargar módulos + ciclo de vida.
- Patrón ya establecido por `wireMockConversationFlow` (PR 3).

### Por qué función, no clase

La función:

- Cierra sobre `bus`, `modules`, `systemPrompt` con closure — todo lo que necesita.
- Devuelve un `unsubscribe` para limpieza.
- Es testeable con un mock del bus y mocks de los módulos.

Una clase añadiría boilerplate (constructor, propiedades, métodos) sin ganancia para una pieza con un solo punto de entrada.

### El campo `tts:audio-ended` transicional

La UI cliente transitions `hablando → silencio` al recibir `tts:audio-ended`. Hasta que el hito TTS exista, **el pipeline emite ese evento simulando duración** (proporcional al largo del texto), igual que hacía el mock:

```typescript
const speakMs = Math.max(2200, text.length * 45);
setTimeout(() => bus.emit('tts:audio-ended', { userId }), speakMs);
```

Cuando llegue el TTS real:

- El TTS módulo recibirá `llm:responded` (o lo invocará el pipeline).
- El TTS emitirá `tts:audio-ended` cuando termine la reproducción real.
- Esta línea del pipeline desaparece.

Documentado con `// transitional` en el código para que sea obvio cuando borrarlo.

### Manejo de errores

Si cualquier paso (router, LLM) falla, el pipeline:

1. Loguea el error.
2. Emite `llm:responded` con un texto fallback y emoción neutral (la UI no queda colgada).
3. Emite `tts:audio-ended` para cerrar el ciclo visual.

El error específico (timeout de Ollama, 401 de Anthropic, etc.) va al log. El usuario solo ve "Algo salió mal procesando tu mensaje".

## Alternativas consideradas

- **Método en `Orchestrator`** (`orchestrator.wireConversationFlow(systemPrompt)`): descartada. Acopla el Orchestrator a chat semantics. Si llega un modo de uso sin conversación (batch processing, robot), el método estorba.
- **Clase `ConversationPipeline`** con métodos: descartada. Boilerplate sin ganancia para un punto de entrada único. Si el pipeline crece (memoria, multi-turn state), reconsiderar — convertir a clase es trivial.
- **Subscribirse desde cada módulo** (cada LLM se autosuscribe a `user:message`): descartada. Crea una telaraña descentralizada — cualquier módulo nuevo puede empezar a escuchar eventos y romper el flujo. Centralizar el wiring en un solo sitio mantiene el flujo legible.
- **Emitir solo `llm:responded`** (no simular `tts:audio-ended`): descartada para V1. La UI se quedaría en estado "hablando" eternamente porque no hay TTS real todavía. Mejor simular cierre.
- **Emitir `llm:chunk` durante streaming**: descartada. Ni `OllamaLLM` (PR 5) ni `AnthropicLLM` (PR 6) implementaron `generateStream` por la decisión del ADR 0014 (structured JSON no se streamea bien). Cuando llegue TTS y se decida el approach de streaming, este pipeline lo absorbe.

## Consecuencias

### Positivas

- **Cliente desktop muestra respuestas reales de Shiro**. Después de mergear, escribir un mensaje en la UI produce el flujo: router → OllamaLLM/AnthropicLLM real → respuesta con emoción. Cierra el hito LLM.
- **Reutilizable**: futuros clientes (móvil, Arduino) heredan el pipeline porque el wiring vive server-side. No cada cliente tiene que reescribirlo.
- **El Orchestrator queda limpio** para otros modos de uso.
- **Mismo patrón que el mock** que reemplaza — diff mental mínimo.

### Negativas / Riesgos

- **Latencia perceptible**: router (300-2000ms) + LLM (500ms-30s según modelo) + delay simulado de TTS. Asumible para chat; cuando llegue TTS real, la duración será exactamente la del audio.
- **Si el LLM se cuelga**, el catch del pipeline emite un fallback genérico pero el log capturará el error. Sin retry — el usuario reintenta manualmente.
- **El `tts:audio-ended` simulado es deuda explícita**. Riesgo: olvidar quitarlo cuando llegue TTS. Mitigación: comentario `// transitional` en el código, mención en este ADR.

### Neutrales

- **El mock (`mock-conversation-flow.ts`) se elimina**: era PR 3, ya cumplió su propósito.
- **`character.systemPrompt`** ya estaba pre-construido en el `BootstrapResult` (PR 4). El pipeline lo consume tal cual.

## Notas de implementación

- `packages/core-host/src/pipeline/conversation-flow.ts` — la función.
- `packages/core-host/src/bootstrap.ts`:
  - Sustituye `wireMockConversationFlow(...)` por `wireConversationFlow(...)`.
  - Pasa `modules` (de `orchestrator.getModules()`) y `systemPrompt`.
- `packages/core-host/src/mocks/mock-conversation-flow.ts` — **eliminado**.
- `packages/core-host/tests/integration/conversation-flow.test.ts` (nuevo):
  - Mock de router y LLMs.
  - Emite `user:message`, verifica orden de eventos: `router:routed` → `llm:responded` → `tts:audio-ended`.
  - Verifica routing: si router devuelve 'cloud', se llama a `llmCloud.generate`.
  - Verifica fallback: si LLM lanza, se emite respuesta de error visible.
- El integration test del bootstrap (`bootstrap.test.ts`) ajusta su expectativa — el text ya no es canned, viene del LLM mockeado.

## Referencias

- [ADR 0001](0001-arquitectura-modular-event-driven.md) — modular event-driven, base del flujo.
- [ADR 0012](0012-split-cliente-server-core-host.md) — el pipeline vive server-side por esto.
- [ADR 0014](0014-llm-structured-output-text-emotion.md) — formato del `llm:responded`.
- [ADR 0015](0015-hybrid-router-classifier-llm-based.md) — el router que invoca este pipeline.
- Mock que reemplaza: `wireMockConversationFlow` (PR 3, ahora eliminado).

## Nota 2026-11-14 — canal de error del turno

- El pipeline emite un evento nuevo, **`llm:failed`**, cuando un LLM no puede
  responder: `{ reason, tier, userId }`. `reason` es una lista cerrada
  (`missing-key`, `auth`, `quota`, `unavailable`, `model-missing`, `unknown`)
  que sale de recorrer la cadena `cause` del error. Cuando el SDK no deja una
  pista legible (falta de clave, tiempo límite, saldo agotado), el módulo LLM
  etiqueta su error con el motivo. El texto del error no viaja: se queda en
  el log.
- Si falla la nube, se emite `llm:failed` con `tier: 'cloud'` y el turno sigue
  en local, como antes. Si falla también el local (o un paso anterior), se
  emite otro con `tier: 'local'` y después la respuesta de error de siempre
  por `llm:responded`, que no cambia.
- Motivo: los fallos del turno no tenían canal de error y el cliente no podía
  distinguir una respuesta de un error ni decir qué arreglar (R-281). Es la
  primera parte de P-12 del [plan de mejora](../plan-mejora-2026-11.md); el
  aviso en el chat llega con el cliente.

## Nota 2026-11-20 — motivo `empty`

- La lista cerrada de `llm:failed` gana un motivo: **`empty`**. El modelo
  contestó, pero sin texto: una respuesta vacía, o cortada por el tope de
  tokens antes de llegar al texto. Antes esa respuesta se entregaba tal cual:
  una burbuja vacía, sin voz y sin aviso.
- La comprobación está en el pipeline, después de cada llamada al LLM, y no en
  cada módulo. Si quien contesta vacío es la nube, el turno sigue en local,
  como con cualquier otro fallo suyo. Si es el local, sale la respuesta de
  error de siempre. Una respuesta vacía no se guarda en la memoria.
- Para el aviso de la clave de la nube, un `empty` cuenta como una respuesta:
  la nube contestó, así que borra un `auth` o `quota` anotado.
- **Queda sin resolver.** Si la nube ya ejecutó herramientas en ese turno y su
  respuesta final llega vacía, responde el modelo local, que no sabe lo que se
  hizo. Ya pasaba con cualquier otro fallo de la nube a mitad del bucle; lo
  corrige P-32 del [plan de mejora](../plan-mejora-2026-11.md), que quita el
  paso a local cuando ya hubo efectos.
- Es el arreglo IN-F del plan de mejora.

## Nota 2026-11-28 — motivo `timeout` y modelo local caliente

Enmienda, implementada en el mismo PR. Sale de la primera sesión de uso real: el primer mensaje se quedó sin respuesta y el aviso decía «No pude hablar con Ollama. Comprueba que está abierto», con Ollama abierto.

**Qué pasaba.** El modelo local no estaba cargado. El clasificador del router cortaba su petición a los 2 s, y cortar una petición cancela en Ollama la carga del modelo. La respuesta del turno volvía a cargarlo desde cero y, con el equipo casi sin memoria libre, no acabó en los 60 s que espera el turno. El motivo del fallo era `unavailable`, el mismo que cuando Ollama no está.

**Qué cambia.**

- La lista cerrada de motivos gana `timeout`: el servicio aceptó la petición y no contestó a tiempo. Lo son una petición que corta el temporizador de quien la hizo (`AbortError`, `TimeoutError`), los tiempos límite de respuesta de `fetch` y el tiempo límite del SDK de Anthropic. No poder conectar, incluido el tiempo límite de conexión, sigue siendo `unavailable`.
- El aviso del modelo local para `timeout` dice que Ollama tarda, que puede estar cargando el modelo y que se vuelva a intentar. El de `unavailable` no cambia.
- `ILLMModule` gana `warmUp`, opcional: deja el modelo listo sin generar nada. `OllamaLLM` lo implementa con un chat sin mensajes, con el mismo `keep_alive` y el mismo contexto que un turno, y espera hasta 5 minutos (`warmUpTimeoutMs`; no admite más, porque es lo que espera `fetch` a una respuesta). No lanza.
- El servidor lo llama al arrancar, sin esperarlo (`warmUpLocalModel`, que solo activa el servidor de verdad: un test no carga un modelo en el equipo de quien lo ejecuta).
- Si un turno agota su tiempo, `OllamaLLM` vuelve a pedir la carga en segundo plano: el siguiente intento encuentra el modelo listo.
- El clasificador deja de esperar a los `timeout_ms`, pero ya no corta la petición: sigue sola y su resultado se descarta. Solo se corta a los 2 minutos, para que una petición colgada no se quede para siempre. Mientras no acaba, los turnos siguientes no lanzan otra: deciden con la heurística.

**Comprobado** contra Ollama con el modelo descargado: una sola carga, el router decide con la heurística a los 2 s y la respuesta llega cuando acaba la carga.

**Queda sin resolver.** Si cargar tarda más que el turno (un equipo sin memoria libre), el primer mensaje sigue sin respuesta: ahora con el aviso que toca y con el modelo cargándose para el siguiente. El estado «listo» del servidor tampoco dice todavía que el modelo se está cargando. Si cargar tarda más de 5 minutos, la carga en segundo plano también se corta y la siguiente empieza de cero. Y el modelo se carga al arrancar aunque esa sesión solo use la nube: ocupa memoria de la tarjeta gráfica mientras Ollama lo mantenga. Si Ollama no está abierto al arrancar, no se reintenta: la carga la paga el primer turno.

## Nota 2026-12-02 — el turno pasa por una cola

Enmienda, implementada en el mismo PR. Es la primera parte de lo que el [ADR 0036](0036-turnos-propios-e-iniciativa.md) §12 anuncia para este ADR, y del paso IN-1 del [plan de mejora](../plan-mejora-2026-11.md).

- **El turno sale de su manejador a una función propia.** El manejador de `user:message` ya solo acepta el turno y lo pone en la cola (`turn-queue.ts`); la cola llama a la función del turno cuando le toca.
- **Un turno a la vez.** Dos mensajes seguidos ya no corren a la vez (R-061): el segundo espera y ve la respuesta del primero, y el primero no lo ve a él.
- **El mensaje del dueño se guarda al empezar su turno**, no al llegar, y con la hora de ese momento: en la memoria queda después de la respuesta anterior. Mientras espera en la cola no está guardado: si el proceso se cae en esos segundos, se pierde.
- **`latencyMs` y `turn:measured` siguen contando desde que llegó el mensaje.** Lo que esperó en la cola es parte de lo que tarda la respuesta, y sale en el «resto» del reparto por etapas.
- Cada turno se anuncia con `turn:accepted` al entrar en la cola y con `turn:ended` al acabar: `replied` si hubo respuesta y `failed` si salió la frase de error. `user:message` gana `messageId`, opcional, que vuelve en `turn:accepted`.

**Queda para los PR siguientes de IN-1:** cancelar un turno (`turn:cancel`), el `turnId` y el origen en los demás eventos, y que el cliente muestre «pensando» desde `turn:accepted`.

## Nota 2026-12-03 — cancelar un turno

Enmienda, implementada en el mismo PR. Cumple el §2 del [ADR 0036](0036-turnos-propios-e-iniciativa.md); es parte del paso IN-1 del [plan de mejora](../plan-mejora-2026-11.md).

- **El turno mira su señal de cancelación al empezar y después de cada espera**: elegir modelo, leer la memoria y llamar al modelo. Cancelado, acaba ahí como `cancelled`: sin `llm:responded`, sin `llm:failed` y sin la frase de error. Tampoco emite `turn:measured`.
- **La misma señal viaja en la petición al modelo** (`signal` en `LLMRequest`) y corta su llamada. Un turno de la nube cancelado no se reintenta con el modelo local, y lo que un modelo conteste tarde se tira.
- **El mensaje del dueño se guarda igual**, también si el turno se canceló mientras esperaba en la cola. La respuesta solo se guarda si llegó a entregarse.
- **La voz.** `dispatchTTS` recibe la señal: si se dispara antes de emitir la voz, no hay `tts:audio` y sale `tts:audio-ended`, igual que cuando falla toda la cadena. El turno acaba como `cancelled` aunque su texto ya se hubiera entregado, y tampoco entonces emite `turn:measured`. No espera a que la síntesis termine: una voz que se quede colgada no retiene al turno ni a la cola.

**Queda para el último PR de IN-1:** no emitir la voz de un turno que el dueño dejó atrás, y los cambios del cliente.

## Nota 2026-12-05 — errores según el origen del turno

Enmienda, implementada en el mismo PR. La decide el [ADR 0036](0036-turnos-propios-e-iniciativa.md) en su §7; es parte del paso IN-4 del [plan de mejora](../plan-mejora-2026-11.md). Lo que sigue vale para el turno que abre Shiro (`packages/core-host/src/initiative/own-turn.ts`); el turno del dueño no cambia.

- **Falla en silencio.** Si el modelo falla o devuelve un texto vacío, queda una línea en el log y `turn:ended` con `failed`. No sale `llm:failed`, no se dice la frase de error, no se prueba el otro modelo y no se reintenta. Nadie preguntó nada: una disculpa en voz alta sería ruido.
- **Puede callar.** Si el modelo contesta `silent`, no se entrega texto ni voz y no se guarda nada en la memoria; el turno acaba como `silent`.
- **Se descarta si llega cualquier otra cosa** antes de entregar su texto: un mensaje del dueño, un aviso del sistema o `turn:cancel`. Acaba como `cancelled`, también sin texto, sin voz y sin nada en la memoria. Con el texto ya entregado, solo un mensaje del dueño o una cancelación le quitan la voz.
- **Se anuncia y se cobra como cualquier turno.** Sale `turn:accepted` al entrar en la cola y `turn:ended` al acabar, también si calla, falla o se descarta, y lo que costó la llamada al modelo se anota a nombre de Shiro.
- **No lleva `router:routed` ni `turn:measured`**, y no guarda ninguna entrada del dueño. El cliente no enseña nada hasta que llega `llm:responded`, que trae `origin: 'shiro'` y el disparo.
- **Antes de abrirlo se comprueba**, por este orden, que el regulador admite ese tipo de disparo, que el tope de gasto no se alcanzó (y que se sabe cuánto se lleva gastado), que hay algún cliente conectado y que la cola está vacía. Si algo no se cumple, no hay turno ni evento.

**Queda para IN-5:** quién llama a esa función. En IN-4 no hay disparos, así que Shiro todavía no habla por su cuenta.

## Nota 2026-12-25 — un turno que falla no contesta

Enmienda, implementada en el mismo PR. Es parte del paso RD-4 del [plan de mejora](../plan-mejora-2026-11.md), que sigue el §4.1 de la [propuesta de rediseño](../design/propuesta-rediseno-escritorio.md).

Hasta ahora, si fallaban los dos modelos, el servidor entregaba una frase fija («Algo salió mal procesando tu mensaje…») como si fuera una respuesta de Shiro, y la decía en voz alta. Desde la nota del 2026-11-14 el motivo de verdad ya viaja en `llm:failed`, así que la frase solo añadía ruido: ocupaba el sitio de una respuesta, no decía la causa y gastaba voz.

- **Un turno del dueño que falla no emite `llm:responded` ni voz.** Salen un `llm:failed` por cada modelo que falló y `turn:ended` con `failed`. Contarlo es del cliente, que lo enseña como una fila del hilo con la causa y lo que se puede hacer.
- **Tampoco emite `tts:audio-ended`**: no hay ninguna voz que esperar. Un cliente que dependía de ese evento para dejar de «pensar» tiene que mirar `turn:ended`, que ya existe desde el 2026-12-02.
- **`turn:measured` se mantiene**, sin `tier` y sin la etapa de la voz: dice cuánto se tardó en fallar.
- **`fallback` sigue en `llm:responded`**, solo para el texto fijo de un recordatorio cuyo modelo falla ([ADR 0036](0036-turnos-propios-e-iniciativa.md) §6). Ese sí se dice: el dueño lo pidió para esa hora.
- **Lo que no cambia:** si falla la nube y contesta el modelo local, el turno es una respuesta normal con un `llm:failed` delante.
- **Un cliente que vuelve tras un corte sabe cómo quedó su mensaje.** `memory:snapshot` dice qué turnos del dueño siguen sin acabar (`pendingTurnIds`), y la respuesta se guarda con el `turnId` del mensaje al que contesta. Sin eso, un turno que falló en la nube y contestó el modelo local durante el corte parecía perdido, y el cliente ofrecía mandarlo otra vez. Por lo mismo, la instantánea se manda también con la memoria privada vacía.

**Lo que se pierde.** Si no estás mirando la pantalla, un fallo ya no se oye. Se acepta: la frase no decía qué había pasado ni qué hacer, y a quien habla con Shiro sin mirar el silencio le dice lo mismo.
