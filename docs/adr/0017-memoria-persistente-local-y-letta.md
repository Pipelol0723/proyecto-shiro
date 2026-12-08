# ADR 0017: Memoria persistente — Letta canónico con LocalMemory como WAL de continuidad

- **Status**: Accepted
- **Fecha**: 2026-05-29
- **Decidido por**: Pipelol0723

## Contexto

Cerrado el hito LLM, Shiro ya conversa pero **olvida**. Cada turno se procesa sin contexto previo: el `LLMRequest.context` que prevé [ADR 0014](0014-llm-structured-output-text-emotion.md) y consume `wireConversationFlow` ([ADR 0016](0016-pipeline-conversational-wiring.md)) llega siempre vacío.

La pieza para resolverlo ya está esbozada:

- `IMemoryModule` ([`packages/core/src/interfaces/IMemoryModule.ts`](../../packages/core/src/interfaces/IMemoryModule.ts)) define `save / getRecent / searchSemantic? / clear` con un `userId` por entrada.
- `modules.config.yaml` ya tiene el slot:
  ```yaml
  memory:
    active: LettaMemory
    fallback_chain: [LocalMemory]
    config:
      letta_url: 'http://localhost:8283'
      local_db_path: './data/memory.db'
  ```

Toca decidir **cómo se materializa**: qué papel juegan ambos backends, qué se guarda, cómo se recupera y cómo se sincroniza con el cliente.

### Restricciones reales

- **Objetivo a largo plazo**: "recordar todo lo que pueda". Memoria es protagonista del producto, no accesorio. Pérdida de turnos = pérdida de valor.
- **Proyecto multi-cliente por diseño**. Hoy hay un desktop; en el roadmap entran móvil, Arduino bridge e IoT bridge. Todos conectan al mismo `core-host` por WebSocket ([ADR 0012](0012-split-cliente-server-core-host.md), [ADR 0013](0013-protocolo-websocket-eventbus.md)). Necesitamos **una memoria centralizada y compartida**, no una por superficie.
- **Docker disponible de forma estable**. El usuario puede mantener el contenedor de Letta corriendo permanentemente; la pregunta "y si Docker no está" deja de ser bloqueante, pero "y si Letta reinicia o tiene un hiccup" sigue siendo un riesgo real (updates, errores puntuales, reinicios).
- **Hardware en transición**. La VRAM no será el cuello de botella inmediato; embeddings remotos (en el contenedor de Letta) o locales son ambos viables.
- **Protocolo WebSocket congelado** ([ADR 0013](0013-protocolo-websocket-eventbus.md)): broadcast-everything, sin acks, sin subscriptions. Cualquier sync inicial tiene que pasar por el bus, no por extensiones del envelope.

## Decisión

**Letta es el almacén canónico de memoria (cronológica, semántica, core memory, consolidación). `LocalMemory` (SQLite) es un write-ahead log invisible al path normal: cada turno se persiste primero en SQLite y se empuja inmediatamente a Letta; un drainer en background reenvía las entradas pendientes si Letta tartamudea. Cero turnos perdidos. El server empuja `memory:snapshot` al cliente al conectar.**

### Letta como almacén canónico

Concreto:

- **Lectura cronológica** (`getRecent`) → Letta.
- **Lectura semántica** (`searchSemantic`) → Letta. Embeddings con `mxbai-embed-large` (default de Letta).
- **Core memory** (datos del usuario siempre presentes en el system prompt) → Letta. El LLM puede escribirla con tool calls.
- **Consolidación / archival** (resúmenes automáticos cuando el log crece) → Letta.
- **Snapshot al cliente al conectar** → Letta.

`LettaMemory` implementa `IMemoryModule` completo (los cuatro métodos incluyendo `searchSemantic`) y expone además un `ping()` para healthcheck.

### `LocalMemory` como WAL de continuidad

`LocalMemory` (SQLite vía `better-sqlite3`) **no se lee desde el path normal**. Su único rol es ser una cola persistente:

1. Cada `save()` escribe primero a SQLite (síncrono, <1ms).
2. Inmediatamente se intenta empujar a Letta.
3. Si Letta confirma, la fila local se marca `synced_at = now()`.
4. Si Letta falla (timeout, 5xx, contenedor reiniciándose), la fila queda con `synced_at = NULL` y un drainer la procesará después.

Cuando todo va bien, la tabla local es estado transitorio — entradas con `synced_at` se podan periódicamente (o nunca, según convenga; el coste de mantener ~años de turnos en SQLite es despreciable y sirve de respaldo offline contra cualquier evento catastrófico de Letta).

`LocalMemory` implementa **solo `save / clear`** (no expone `getRecent` ni `searchSemantic`); el contrato `IMemoryModule` se cumple en el wrapper, no en esta clase aislada.

### `MemoryManager` con write-ahead log

Wrapper que implementa `IMemoryModule` y orquesta el WAL:

```
class MemoryManager implements IMemoryModule:
  save(entry):
    1. localMemory.save(entry)              # SQLite, síncrono, devuelve ya
    2. enqueueForLetta(entry)               # fire-and-forget al drainer
    3. resolve

  getRecent(userId, limit):
    return letta.getRecent(userId, limit)   # Letta es la verdad

  searchSemantic(query, userId, limit):
    return letta.searchSemantic(query, userId, limit)

  clear(userId):
    await Promise.all([
      letta.clear(userId),
      localMemory.clear(userId),
    ])
```

El drainer:

- Worker en background (loop con `setInterval`).
- Cada ~5 segundos: si hay entradas con `synced_at IS NULL`, intenta empujarlas a Letta en orden cronológico.
- Si Letta no responde (`ping()` falla), espera al siguiente ciclo. No bloquea, no escala el intervalo (lineal y predecible).
- Si Letta confirma, marca la fila local como sincronizada.
- Logging mínimo: solo cambio de estado ("Letta down — N entradas pendientes" / "Letta up — drenando N entradas").

### `MemoryEntry` gana un `id`

Para deduplicar al sincronizar (caso típico: el manager ya envió a Letta pero perdió la respuesta por timeout; reintentar duplicaría):

```typescript
interface MemoryEntry {
  id: string; // UUID v7 generado al construir el entry, antes del save
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  userId: string;
  metadata?: Record<string, unknown>;
}
```

UUID v7 (ordenable por tiempo) — ordenación local barata, idempotencia en Letta porque el `id` se manda como clave externa.

### Schema SQLite

```sql
CREATE TABLE messages (
  id           TEXT PRIMARY KEY,              -- UUID v7
  user_id      TEXT NOT NULL,
  role         TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  text         TEXT NOT NULL,
  timestamp    TEXT NOT NULL,                 -- ISO 8601
  metadata     TEXT,                          -- JSON
  synced_at    TEXT                           -- ISO 8601 cuando Letta confirma; NULL = pendiente
);

CREATE INDEX idx_messages_pending ON messages(synced_at) WHERE synced_at IS NULL;
CREATE INDEX idx_messages_user_time ON messages(user_id, timestamp);
```

El índice parcial sobre `synced_at IS NULL` mantiene el drainer barato — escanea solo lo no sincronizado.

### Granularidad: verbatim

Un `MemoryEntry` por turno, sin transformaciones por nuestra parte:

- `user:message` → `save({ id: uuid, role: 'user', text, timestamp, userId, metadata })`.
- `llm:responded` → `save({ id: uuid, role: 'assistant', text, timestamp, userId, metadata: { emotion, tier, latencyMs } })`.

La consolidación / summarization la hace **Letta** internamente cuando el archival crece. Nosotros guardamos verbatim; Letta decide cuándo comprimir.

### Recuperación: cronológica + semántica desde Letta

Cada turno, antes de invocar al LLM, el pipeline pide:

```
recent      = await memory.getRecent(userId, N)            // Letta
relevant    = await memory.searchSemantic(text, userId, M) // Letta
context     = formatContextForLLM(recent, relevant)
llm.generate({ text, systemPrompt, context, userId })
```

Si Letta no responde dentro de un timeout corto (~1.5s), el pipeline procede **sin contexto** (mensaje guardado igual gracias al WAL, simplemente Shiro responde "ciego" ese turno). Logueado como warn. No rompe el turno.

### Tamaños: N=5, M=3 (configurables)

Defaults conservadores en `modules.config.yaml`:

```yaml
memory:
  config:
    recent_limit: 5
    semantic_limit: 3
    snapshot_limit: 20 # cuántos turnos enviamos al cliente al conectar
    drainer_interval_ms: 5000 # cada cuánto el drainer intenta empujar pendientes
    letta_timeout_ms: 1500 # timeout de reads en el hot path del LLM
```

Cambiar el valor no requiere recompilar.

### Sync con cliente: `memory:snapshot` post-conexión

Nuevo evento tipado en `EventMap`:

```typescript
'memory:snapshot': { entries: MemoryEntry[]; userId: string }
```

Flujo:

1. Cliente abre la conexión WebSocket.
2. Server detecta nueva conexión (en `WebSocketServerTransport`).
3. Server hace `memory.getRecent(userId, snapshot_limit)` (que va a Letta) y emite `memory:snapshot` al bus. El `WebSocketServerTransport` lo entrega al cliente recién conectado.
4. Cliente recibe el evento; `useCompanionState` despacha `HYDRATE_FROM_MEMORY` al `companionReducer`, que mapea `MemoryEntry[]` a `CompanionMessage[]` y reemplaza `history` **solo si está vacío** (evita duplicar si ya hubo turnos en la sesión actual).

No tocamos el envelope WebSocket ([ADR 0013](0013-protocolo-websocket-eventbus.md)) — `memory:snapshot` es un evento más del bus.

### `userId` por ahora hardcodeado

El companion es de un solo dueño. El pipeline usa `userId: 'default'` constante. La interfaz mantiene el campo para multi-user futuro pero **no lo ejercitamos**.

## Alternativas consideradas

### Sobre el alcance del hito

- **Solo `LocalMemory` ahora, Letta más tarde**: descartada. Letta es la pieza con core memory editable, consolidación automática y semántica de calidad — exactamente lo que el objetivo "recordar todo lo más posible a largo plazo" pide. Aplazarla deja el hito a medias.
- **Solo `LettaMemory`, sin WAL local**: descartada. Cuando Letta reinicia (updates, restarts del contenedor, errores puntuales), los turnos de esos segundos se perderían. Para un proyecto cuyo objetivo es "no olvidar nada", la pérdida no es aceptable. El WAL es barato como póliza.

### Sobre la arquitectura entre backends

- **Write-through dual síncrono** (escribir a ambos antes de devolver): descartada. Cada turno pagaría la latencia de Letta (red + embeddings) en el hot path. El WAL asíncrono da la misma garantía de no-pérdida sin colgar la conversación.
- **`LocalMemory` también con búsqueda semántica vía Ollama embeddings**: descartada. Duplica lo que Letta hace mejor. La semántica vive en Letta; LocalMemory solo persiste.
- **Migración one-shot al volver Letta** (sin loop de background, solo al detectar swap): descartada. Requiere un evento de "swap" claro y deja ventanas de inconsistencia. El loop periódico es más simple y predecible.
- **Sync bidireccional** (Letta → Local también, para snapshot rápido al cliente): descartada para V1. El snapshot al conectar puede pagar la latencia de Letta sin problema (~100-300ms). Si en el futuro duele, se introduce un cache local de lectura sin reescribir el ADR.

### Sobre la recuperación

- **Solo cronológica (últimos N)**: descartada. Mensajes relevantes antiguos se pierden cuando la conversación crece. Letta da semántica gratis.
- **Solo semántica**: descartada. Sin un mínimo de turnos cronológicos contiguos, el LLM pierde el hilo inmediato ("¿de qué hablábamos hace dos turnos?").

### Sobre la granularidad

- **Verbatim + resumen periódico nuestro (con LLM)**: descartada. Letta ya consolida internamente; duplicaríamos lógica. Si en el futuro queremos control sobre cómo se resume, se reconsidera.
- **Solo resúmenes**: descartada. Perdemos fidelidad para depurar y reentrenar a Letta si cambiamos backend.

### Sobre el comportamiento si Letta no responde

- **Server falla con error claro**: descartada. Romper el arranque por un hiccup de Letta es hostil cuando hay un WAL que sigue salvando turnos.
- **Bloquear el turno hasta que Letta responda**: descartada. Latencia perceptible y mala UX. Mejor responder sin contexto y guardar el turno; cuando Letta vuelva, el contexto vuelve en el siguiente turno.

### Sobre el sync con el cliente

- **Mantener cliente session-local (sin sync inicial)**: descartada. Memoria persistente que no se ve en la UI es media memoria.
- **Cliente pide explícitamente con `memory:request`**: descartada como diseño base. Push automático evita un round-trip y siempre quieres tu historial al conectar.
- **Extender el envelope WebSocket con `kind=snapshot`**: descartada. Toca [ADR 0013](0013-protocolo-websocket-eventbus.md) sin ganancia frente a un evento del bus.

## Consecuencias

### Positivas

- **Cero turnos perdidos**. Letta puede reiniciar, perder red, dar un hiccup — el WAL captura y reenvía.
- **Hot path rápido**. `save()` devuelve en sub-ms (SQLite); el push a Letta no bloquea la conversación.
- **Shiro recuerda turnos previos con calidad real**. Core memory editable + semántica de Letta + cronológica reciente.
- **Cliente arranca con historial visible**. Cerrar y reabrir la app no pierde el chat.
- **Multi-cliente by default**. Cuando aparezca el móvil, Arduino o robot, conectan al mismo `core-host` por WS, hablan con el mismo Letta. Ningún diseño nuevo.
- **Seguro contra lock-in de Letta**. Si Letta cambia drásticamente o quieres migrar a otro backend, el log crudo está en SQLite — migración posible.

### Negativas / Riesgos

- **Complejidad del drainer**. Un loop de background, un índice parcial, manejo de errores de red. Aislado en una clase, pero pieza que mantener.
- **Letta como dependencia operativa real**. Aunque hay WAL, los reads dependen de Letta — si Letta está caído mucho rato, el LLM responde sin contexto y la experiencia degrada. Mitigación: monitoreo básico, retry, alertas en log cuando el backlog crezca.
- **Doble escritura en disco**. Cada turno toca SQLite y Letta. Storage barato pero no cero.
- **Potencial drift de schema entre SQLite y Letta**. Si Letta cambia su modelo de datos, el push del drainer puede romper. Mitigación: la API de Letta es estable; cambios mayores se reflejarían en bump de versión del cliente HTTP.
- **`memory:snapshot` se emite también en re-conexiones** (no solo en primer arranque). El reducer compensa: solo hidrata si `history` está vacío. Cualquier nueva lógica que reaccione a este evento debe ser idempotente.

### Neutrales

- **`searchSemantic?` deja de ser opcional en la práctica**. La interfaz lo mantiene opcional por contrato, pero el `MemoryManager` siempre lo expone (delegando a Letta).
- **`cloud_threshold` del router sigue deprecated** ([ADR 0015](0015-hybrid-router-classifier-llm-based.md)); este ADR no lo toca.
- **`userId` queda en `'default'` constante**. Multi-user es post-MVP.
- **`MemoryEntry` gana `id: string`**. Cambio menor del contrato; las implementaciones existentes (`NoopMemory`) lo generan vacío o con un placeholder; los tests se ajustan.

## Consideraciones futuras (fuera del alcance de este ADR)

Estos puntos se decidirán **cuando aparezcan los clientes correspondientes**, no antes. La arquitectura actual los habilita sin diseño extra; lo que cambiará es la operativa.

- **Memoria offline en clientes "móviles"** (robot operando sin red al servidor, Arduino con conexión intermitente). Cada cliente podría mantener su propio WAL local y sincronizar al volver — patrón equivalente al que aquí montamos en el server, replicado en el edge. Decisión real cuando el robot exista y sepamos qué autonomía necesita.
- **`clientId` / `deviceId` en `MemoryEntry`** (saber si Pipe dijo X desde el desktop, el móvil o el robot). Añadir un campo opcional a `MemoryEntry` cuando aparezca el segundo cliente es trivial — migración SQL de una columna con default `'unknown'` para entradas viejas.
- **Multi-agente en Letta** (un agente Shiro por superficie vs un solo Shiro compartido). Letta lo soporta nativo. Decisión depende de qué se sienta mejor cuando haya dos clientes funcionando.

No los planeamos hoy: hacerlo sin tener las superficies reales = adivinar abstracciones.

## Notas de implementación

### Paquete `core`

- `packages/core/src/interfaces/IMemoryModule.ts` — añadir `id: string` a `MemoryEntry`.
- `packages/core/src/modules/memory/local-memory.ts` — clase `LocalMemory` (solo `save / clear`), schema SQL inline, `better-sqlite3` como dependencia.
- `packages/core/src/modules/memory/letta-memory.ts` — clase `LettaMemory` (los cuatro métodos + `ping()`), `fetch` global.
- `packages/core/src/modules/memory/memory-manager.ts` — `MemoryManager` con drainer, expone `IMemoryModule` completo.
- `packages/core/src/types/events.ts` — añadir `'memory:snapshot': { entries: MemoryEntry[]; userId: string }` al `EventMap`.
- Tests: `LocalMemory` con DB `:memory:`, `LettaMemory` con `fetch` mockeado, `MemoryManager` simulando Letta cayendo/volviendo y validando que el drainer drena en orden y marca `synced_at`.

### Paquete `core-host`

- `packages/core-host/src/bootstrap.ts` — registrar factories de `LocalMemory`, `LettaMemory` y `MemoryManager`; instanciar el manager con ambos backends; arrancar el drainer.
- `packages/core-host/src/pipeline/conversation-flow.ts` — antes de `llm.generate`, llamar a `getRecent` y `searchSemantic` con timeout; pasar `context`. Tras `llm:responded`, persistir user msg + assistant msg.
- `packages/core-host/src/server.ts` (o donde vive `WebSocketServerTransport`) — al detectar nueva conexión, emitir `memory:snapshot` con los últimos `snapshot_limit` turnos.

### Paquete `desktop`

- `packages/desktop/src/state/companion-reducer.ts` — nueva action `HYDRATE_FROM_MEMORY` que mapea `MemoryEntry[]` a `CompanionMessage[]`. Reemplaza `history` solo si está vacío.
- `packages/desktop/src/state/useCompanionState.ts` — `useBusEvent('memory:snapshot', …)` → dispatch `HYDRATE_FROM_MEMORY`.

### Config

- `config/modules.config.yaml` — actualizar bloque `memory.config` con `recent_limit`, `semantic_limit`, `snapshot_limit`, `drainer_interval_ms`, `letta_timeout_ms`. El schema zod los valida con defaults.

### Documentación operativa

- README: sección de cómo arrancar Letta (docker compose snippet, healthcheck).
- `docs/architecture.md`: diagrama mermaid del flujo `pipeline → MemoryManager → Letta` con la rama WAL → SQLite → drainer.

## Referencias

- [ADR 0001](0001-arquitectura-modular-event-driven.md) — modular event-driven; la memoria vive como un módulo más.
- [ADR 0007](0007-module-loader-registry.md) — registry de factories que el `MemoryManager` usa.
- [ADR 0012](0012-split-cliente-server-core-host.md) — la memoria vive server-side por esto.
- [ADR 0013](0013-protocolo-websocket-eventbus.md) — protocolo intacto; `memory:snapshot` viaja como evento del bus.
- [ADR 0014](0014-llm-structured-output-text-emotion.md) — el `LLMRequest.context` que este ADR rellena.
- [ADR 0016](0016-pipeline-conversational-wiring.md) — pipeline que se extiende con el wiring de memoria.
- Interfaz: [`packages/core/src/interfaces/IMemoryModule.ts`](../../packages/core/src/interfaces/IMemoryModule.ts).
- Letta: <https://docs.letta.com/> — servicio de memoria canónico.
- `better-sqlite3`: <https://github.com/WiseLibs/better-sqlite3>.

## Nota 2026-11-19

Enmienda (P-10 del plan de mejora; cierra R-072, R-095, R-096, R-175 y R-176), implementada en el mismo PR. Cambia dos cosas de la decisión y fija una que estaba abierta.

**1. El historial reciente sale de SQLite, no de Letta.** `MemoryManager.getRecent` lee de `LocalMemory`. Es local e inmediato, ve los turnos que aún no se han sincronizado y funciona con Letta apagado. Sustituye lo que dice «Sobre el comportamiento si Letta no responde» para `getRecent`: antes devolvía `[]`, y Shiro no recordaba ni lo dicho un minuto antes; el chat tampoco recuperaba su historial al reconectar (`memory:snapshot` usa la misma lectura). Vale también para todas las frases del cuerpo que mandan `getRecent` o el snapshot a Letta, o que dicen que `LocalMemory` no se lee en el camino normal o que solo sirve para `save` y `clear`: se dejan como se escribieron y manda esta nota. `searchSemantic` no cambia: sigue en Letta y devuelve `[]` si Letta no está.

- Reparto resultante: SQLite da la continuidad (lo reciente) y Letta el recuerdo por parecido (lo lejano).
- El mensaje que se está contestando no entra en su propio contexto. `getRecent` acepta `excludeId` y el pipeline pasa el id del mensaje actual; de los resultados de `searchSemantic` se quita también, pidiendo uno de más para no perder su hueco. Un recuerdo parecido que ya está entre lo reciente tampoco se repite.
- **El historial no separa por usuario.** La memoria es de un solo dueño. El cliente habla como `me` y el servidor guarda lo suyo, y pide el historial al conectar, con el `user_id` de la configuración; todo es la misma conversación. Letta tampoco los separaba (un agente, una memoria), y al pasar a SQLite se mantiene así a propósito: filtrando por usuario, el chat volvía vacío al reconectar. Separar por cliente llegará con el `clientId` del [ADR 0026](0026-estacion-holografica-pepper-ghost-cliente-ligero.md).
- A igual marca de tiempo, el orden es el de guardado.
- En el `memory:snapshot`, los turnos `tool` viajan sin metadata. El chat no los enseña, y ahora que el historial sale de SQLite esa metadata (argumentos y salida de la herramienta) habría empezado a salir del servidor.

**2. SQLite es el registro local de la conversación, no un WAL que se vacía.** Este ADR lo llama «WAL de continuidad» y no decía qué pasa con las filas ya sincronizadas. Queda decidido:

- **Decidido por el dueño el 2026-11-19: se guarda todo, y borrar es una opción suya.** Nada se borra de forma automática, ni por antigüedad ni por tamaño. Borrar es siempre una acción explícita del dueño.
- **Los turnos de conversación no se borran solos.** Sincronizados o no, se quedan. Son la única fuente para reindexar Letta si se pierde o se cambia de modelo de embeddings, y es lo que se copia al homelab (P-11a).
- **Lo que se acota es el tamaño de cada fila.** La salida de una tool se guarda recortada a 4000 caracteres en la metadata del turno `tool`; el resumen legible sigue entero en `text`, que es lo que va a Letta y al contexto. Los argumentos de la tool no se recortan.
- **El tamaño se vigila, no se limita.** Al arrancar se registran el número de turnos y lo que ocupa el archivo.
- **La opción de borrar aún no está en la app.** La pieza base existe: `clear` borra la conversación entera en SQLite y, si Letta está arriba, también allí. Faltan el modo de pedirlo desde la app, decidir si se podrá borrar por partes (un periodo, un turno) y que un borrado hecho con Letta apagado llegue a Letta cuando vuelva. Es trabajo de P-11b, que deja de ser una retención automática.
- En el código y en los documentos sigue apareciendo «WAL» como nombre de `LocalMemory`: léase «registro local».

**3. El esquema lleva versión.** `PRAGMA user_version` vale 1, que es el esquema que ya había. Al abrir una base anterior (v0) con turnos, se deja antes una copia junto al archivo (`memory.db.v0.bak`) y después se migra; si la copia no se puede hacer, no se migra. La copia se escribe aparte y se renombra al terminar, así que un `.bak` que existe está siempre entero. Una base de una versión posterior no se abre ni se toca: la versión se comprueba antes de cualquier escritura. El próximo cambio de esquema sube el número y añade su paso.

## Nota 2026-11-20

El arranque del core-host ya no espera a que la memoria termine de arrancar (P-13 del plan de mejora). El primer paso de `MemoryManager.start()` es un ping a Letta, que puede tardar decenas de segundos si Letta no contesta, y antes el servidor no atendía a nadie hasta que terminaba.

- Mientras ese ping no termina, Letta cuenta como no disponible: no hay recuerdos por parecido y los turnos se guardan solo en SQLite. Cuando termina, el drenado los envía.
- Lo reciente y el historial que se manda al conectar no dependen de eso: salen de SQLite (nota del 2026-11-19).
- Si la memoria se para mientras arranca, no deja el drenado en marcha ni escribe en la base ya cerrada. Si en ese momento estaba creando el agente de Letta, el agente queda creado pero sin guardar, y se avisa en el log.

## Nota 2026-11-20 (2) — volver a llenar Letta desde la memoria local

- Los turnos ya enviados a Letta no se reenvían solos. Si Letta se cambia por
  otro, o se restaura vacío, el manager crea un agente nuevo (ADR 0018) y ese
  agente se queda sin el historial (R-330).
- `npm run reindex-memory` lo arregla desde la memoria local, que guarda todos
  los turnos: los deja todos como pendientes de enviar y olvida el agente
  anotado. En el siguiente arranque se crea un agente y el drainer los reenvía
  por lotes. No borra ningún turno ni toca Letta.
- Sin `--yes` solo dice lo que haría. Con el `core-host` en marcha no hace
  nada: el servidor tiene el agente en uso.
- No es automático a propósito: reenviar todo el historial porque un día no se
  encontró el agente (por ejemplo, apuntando a otro Letta por error) duplicaría
  la memoria sin que nadie lo pidiera.
- Es la última pieza de P-11a del [plan de mejora](../plan-mejora-2026-11.md);
  el procedimiento completo está en [`RESTORE.md`](../../RESTORE.md).

## Nota 2026-11-28 — borrar por periodo (P-11b, primera parte)

Enmienda, implementada en el mismo PR. Cumple lo que dejó pendiente la nota del 2026-11-19. El dueño decidió el 2026-11-28 el alcance: se puede borrar todo o un periodo; borrar un turno suelto queda para más adelante. Esta parte es el núcleo. Pedirlo desde la app llega en los PR siguientes.

- **`clear` admite `since`.** Sin él borra toda la conversación; con él, los turnos desde ese instante, incluido. `since` tiene que ser un instante completo, con fecha, hora y zona, y la fecha tiene que existir: una fecha a secas se rechaza, porque sería medianoche en UTC y no la del dueño. No separa por usuario, como el resto de la memoria.
- **En local se borra al momento, y no queda en el archivo.** `countSince` dice antes cuántos turnos serían. SQLite pisa con ceros lo que borra (`secure_delete`) y, tras cada borrado, se vacía el diario (`-wal`), donde seguían las páginas anteriores. Si en ese momento otro programa está leyendo la memoria (una copia de seguridad, por ejemplo), el diario no se puede vaciar: se avisa en el registro y queda para el siguiente punto de control.
- **En Letta no se borra por partes: se vacía y se vuelve a llenar.** Todo lo que hay en Letta sale de SQLite, así que tras un borrado se borran todos sus recuerdos y los turnos que quedan en local se marcan como pendientes; el drainer los reenvía por lotes, con su fecha. Se descartó borrar allí solo los recuerdos del periodo: dependía de con qué fecha y en qué orden los devuelve Letta, y ninguna de las dos cosas está comprobada. Vaciar y reenviar usa solo lo que ya se usaba (el borrado completo y el drenado).
- **Cuesta lo mismo borrar un minuto que un mes.** El coste depende de todo el historial, no del periodo: Letta borra sus recuerdos uno a uno y después se rehacen los embeddings de lo que queda, un lote por ciclo del drainer. Mientras dura, la búsqueda por parecido trae menos; el historial reciente no se resiente, porque sale de SQLite.
- **El borrado en Letta se anota y después se aplica.** Queda en `meta` (`pending_clear`) y sobrevive a un reinicio. Si Letta responde, se aplica enseguida; si no, lo aplica el drainer cuando vuelva, antes de enviar nada. Sustituye a la limitación del 2026-11-19: con Letta apagado, allí no se borraba.
- **Mientras hay un borrado sin aplicar no se envía nada a Letta.** Lo nuevo espera en SQLite, igual que cuando Letta está apagado.
- **Nunca se aplican dos a la vez, y ninguno se pierde.** La marca cambia con cada petición y solo se quita si sigue siendo la que se leyó al empezar; si llegó otro borrado mientras tanto, se repite. Lo aplique quien lo aplique, antes de vaciar Letta se espera a los turnos que ya iban de camino, y un drenado se corta en cuanto se pide un borrado.
- **`clearLocal` no espera a Letta.** Borra en local, dice cuántos turnos fueron y devuelve aparte cuándo queda Letta al día. Es lo que usa quien tiene que contestar al dueño enseguida. `clear` es lo mismo esperando.
- **`reindex-memory` se niega si hay un borrado sin aplicar**, y al mirar sin `--yes` lo avisa. Olvidaría el agente de Letta que aún guarda lo borrado, y ya nadie lo vaciaría.

**Hay que saberlo.**

- Las copias de seguridad anteriores conservan lo borrado. También la copia `memory.db.v0.bak` que deja la migración, si existe. Y no se pisa lo que se borró antes de este cambio, ni lo que Letta deja en su Postgres hasta que hace limpieza.
- Que `clear` termine sin error no dice que Letta esté ya vaciada: si no respondía, queda pendiente (`clearPending`). Hoy solo se ve en el registro; el estado del servidor todavía no lo dice.
- Un envío a Letta que el cliente dio por perdido (tiempo agotado) y que Letta termina después de vaciarse deja allí ese turno. Si el turno sigue en local, queda repetido; si se había borrado, se queda en Letta hasta el siguiente borrado. Es raro: hace falta un envío atascado justo en ese momento.
- La respuesta de un turno que estaba en curso al borrar se guarda después y sobrevive.
- No se ha probado contra un Letta de verdad: los tests usan un cliente simulado.

## Nota 2026-11-28 (2) — pedir el borrado por el bus (P-11b, segunda parte)

Enmienda, implementada en el mismo PR. Es la manera de pedir el borrado desde un cliente. Son dos pasos, para que un solo mensaje por el bus no pueda borrar nada.

1. **`memory:clear-preview`** con un alcance: `today`, `week` o `all`. No borra. El servidor fija el periodo con su reloj («hoy» empieza a medianoche, hora local; «la semana» son los siete días anteriores), cuenta los turnos que entran y contesta **`memory:clear-previewed`** con el recuento y una ficha.
2. **`memory:clear`** con esa ficha. El servidor borra desde el instante que fijó en el recuento, no desde el que tocaría al confirmar, y contesta **`memory:cleared`** con los turnos borrados, desde cuándo y si en Letta sigue pendiente.

El periodo tiene principio pero no final: lo que se diga entre el recuento y la confirmación también se borra, así que los turnos borrados pueden ser alguno más que los del recuento. `memory:cleared` lleva la cifra real.

La ficha caduca a los dos minutos, vale una sola vez y deja de valer si se pide otro recuento. Sin una ficha válida el servidor contesta **`memory:clear-rejected`** con el motivo (`unknown-token`, `expired` o `failed`) y, salvo en `failed`, no ha tocado nada.

El alcance es una lista cerrada (`MEMORY_CLEAR_SCOPES`): el cliente no manda fechas. Así el periodo lo decide siempre el servidor, y borrar un turno suelto, cuando llegue, será otro alcance.

**Quién puede pedirlo.** Cualquier cliente conectado al bus. El bus no distingue clientes hasta que tenga token ([ADR 0027](0027-autenticacion-token-bus-stt-multicliente.md)); es la misma frontera que el resto de eventos, anotada en la fila SEC-01 de la revisión de seguridad. Los dos pasos no son un control de acceso: protegen de un mensaje suelto o repetido, no de un cliente que quiera borrar.

## Nota 2026-12-05 — la marca de un turno propio también va a Letta

Enmienda, implementada en el mismo PR. Completa la «marca de origen» del [ADR 0036](0036-turnos-propios-e-iniciativa.md) §7; es parte del paso IN-4 del [plan de mejora](../plan-mejora-2026-11.md).

- **Lo que Shiro dijo por su cuenta se guarda en Letta con una etiqueta más, `shiro:origin:shiro`.** El resto de los metadatos de una entrada sigue sin ir a Letta. Esta marca es la excepción: sin ella, lo que vuelve de la búsqueda por parecido salía en el contexto del modelo como una respuesta cualquiera, y el ADR 0036 pide que conste igual que en la app.
- **Al leer, la etiqueta vuelve como `metadata.origin`**, y solo en entradas de Shiro. El disparo (`trigger`) no va a Letta: está en la memoria local, que es de donde lee la app.
- **Los passages que ya había no cambian.** Ninguno era de un turno propio: hasta IN-4 no existían.
- Volver a llenar Letta desde la memoria local (nota del 2026-11-20) pone la etiqueta, porque usa el mismo guardado.
- **Depende de que Letta devuelva las etiquetas con cada resultado**, como ya dependía el rol: sin ellas, lo que llega de la búsqueda sale como un mensaje del dueño. El cliente de Letta las declara en la respuesta de la búsqueda; no se ha comprobado contra un Letta en marcha.

## Nota 2026-12-07 — esquema 2: la tabla de apuntes (ME-1)

Enmienda, implementada en el mismo PR. La anuncia el [ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §12; es parte del paso ME-1 del [plan de mejora](../plan-mejora-2026-11.md).

- **`PRAGMA user_version` pasa a valer 2.** La versión 2 añade la tabla `notes`, los apuntes del ADR 0037 §2. La tabla `messages` no cambia: los turnos siguen siendo el registro de la conversación.
- **La migración solo crea la tabla.** Al abrir una base en la versión 1 con turnos, se deja antes la copia `memory.db.v1.bak`, con las reglas de la nota del 2026-11-19: no se pisa si ya existe y, si no se puede hacer, no se migra. Una base sin turnos se migra sin copia. Una base v0 llega a la 2 de una vez, con su copia `.v0.bak`.
- **La tabla rechaza lo que no encaja:** un tipo, un estado o una importancia que no existen, un texto vacío o de más de una línea, una fecha sin día, un día que no está en el calendario, un tema que se repite cada año, un `source_ids` que no es una lista JSON y un `raise_count` que no es un entero. Los límites que se afinan con el uso (cuántos apuntes, cuánto mide el texto) no van en la tabla: son de la configuración y llegan con ME-2.
- **Abrir la base es migrarla.** La migra cualquier programa de esta versión que la abra, también uno que solo consulta: `npm run reindex-memory` sin `--yes` no cambia ningún turno, pero deja la base en la versión 2.
- **Una versión anterior del programa ya no abre la base**, y lo dice en vez de tocarla (misma nota). Para volver atrás está la copia.
- **La copia `.v1.bak` guarda los turnos de ese momento**, también los que se borren después: vale para ella el aviso de la nota del 2026-11-28 sobre `memory.db.v0.bak`.
- **Todavía nadie escribe ni lee apuntes**, y vaciar la memoria no los toca. Las dos cosas llegan con ME-2, con su enmienda.
- **Lo que sigue sin cubrir**, igual que desde la nota del 2026-11-19: la copia y la migración están pensadas para un solo programa abriendo la base. Si dos arrancan a la vez sobre una base por migrar, no se coordinan: uno puede no arrancar (basta repetirlo) y la copia puede hacerse cuando la base ya está migrada. Y restaurar una copia de seguridad no aparta un `.v1.bak` que ya hubiera: si la base restaurada es anterior a la migración, el siguiente arranque la migra sin copiarla de nuevo; la copia de seguridad de la que salió sigue en su carpeta.

## Nota 2026-12-07 (2) — lectura con filtros (ME-1)

Enmienda, implementada en el mismo PR. La anuncia el [ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §12 y la describe su §7; es parte del paso ME-1 del [plan de mejora](../plan-mejora-2026-11.md).

- **La memoria local se puede leer con filtros**, además de «los últimos N»: por rol, por periodo (desde, incluido; hasta, sin incluirlo), a partir de una entrada y por origen (lo que Shiro dijo por su cuenta, o todo menos eso), con un límite. `IMemoryModule` gana un método opcional, `query`, y `MemoryManager` lo sirve desde SQLite: funciona con Letta apagado y no separa por usuario, igual que el historial reciente.
- **El orden es estable:** por hora y, a igual hora, por orden de guardado. El resultado sale siempre del más antiguo al más reciente; si hay más entradas que el límite, se elige quedarse con las más recientes (por defecto) o con las más antiguas.
- **Un fallo no se convierte en una lista vacía.** A diferencia del historial reciente, si SQLite falla, o si la entrada desde la que se pide leer ya no existe, la lectura lo dice. Quien la usa para llevar la cuenta de por dónde va (el repaso de los apuntes) tiene que distinguir «no hay nada» de «no se pudo leer».
- **Los límites del periodo se comparan como instantes.** Las marcas de tiempo se guardan como texto, siempre en la misma forma; la lectura lleva a esa forma el «desde» y el «hasta» que recibe, así que el mismo momento vale igual escrito sin milésimas o en otra zona horaria. Si uno de los dos no es una fecha, la lectura falla.
- **La entrada de partida y las filas se leen del mismo estado de la base**, en una sola transacción.
- **Letta no gana filtros.** El recuerdo por parecido sigue igual.
- **Nadie la usa todavía:** su primer uso es el repaso, en ME-2.

## Nota 2026-12-07 (3) — vaciar la memoria borra también apuntes (ME-2)

Enmienda que anuncia el [ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §12 y que cumple su §9.

- **Qué se borra.** `clear`, con periodo o sin él, borra en SQLite los turnos y, en la misma operación, los apuntes **creados o cambiados** desde ese instante: un apunte antiguo que se corrigió o se cerró con algo de lo borrado se borra entero. Sin periodo se borran todos.
- **Una sola operación.** Turnos y apuntes van en la misma transacción: si falla, no se borra nada. Por eso el almacén de apuntes comparte la conexión de la memoria local.
- **Caducar no es cambiar.** Un apunte al que solo se le pasó el plazo (un tema a los 30 días sin cambios, una fecha al tercer día) cambia de estado sin que se mueva su fecha de cambio, así que un vaciado reciente no se lo lleva.
- **El repaso no se queda apuntando a algo borrado.** Hasta dónde llegó el repaso se guarda junto a los apuntes. Si la entrada en la que se quedó cae en el borrado, el repaso sigue desde el momento del vaciado: todo lo posterior a ella también se borró. Al vaciarlo todo pasa lo mismo.
- **Lo que no cambia.** El recuento previo (`memory:clear-previewed`) y `memory:cleared` siguen hablando solo de turnos: los apuntes no se cuentan. El resto del contrato del vaciado con dos almacenes es de ME-4.
- Las copias de seguridad ya hechas conservan los apuntes borrados, igual que los turnos.

## Nota 2026-12-08 — dos almacenes: el privado y el público (ME-4)

Enmienda que anuncia el [ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §12 y que cumple su §6, §9 y §10.

- **Dos gestores.** El arranque monta un segundo `MemoryManager`, el almacén público, con la misma configuración que el privado salvo su archivo SQLite (por defecto `memory-public.db`, al lado del privado) y su agente de Letta. Sus ajustes van en `modules.memory.config.public`. Si los dos apuntan al mismo archivo o al mismo agente, o el público no se puede abrir, el servidor no arranca.
- **Vistas.** El código de un turno no recibe un gestor sino una vista. La privada guarda en el almacén privado y lee de los dos: lo reciente son los últimos N entre ambos, por hora, y lo parecido se pide a cada uno por separado. La pública solo conoce el almacén público.
- **Sync con cliente.** `memory:snapshot` lleva `scope` y cada entrada dice de qué almacén salió. Sale de la vista del ámbito vigente al conectar un cliente y al cambiar de ámbito. Al cambiar, y al conectar con un modo público puesto, se manda aunque esté vacío: la app sustituye lo que enseñaba.
- **Vaciar.** `memory:clear-preview` y `memory:clear` llegan a los dos almacenes con el mismo alcance. El recuento suma los dos y dice cuántos turnos son públicos (`publicCount`); `memory:cleared` lleva `publicDeleted`. Se borra primero el privado: si falla, el público no se toca. Si falla el público con el privado ya borrado, `memory:cleared` lleva `incomplete: true`. Con un modo público puesto no se da el recuento ni se borra (`memory:clear-rejected`, motivo `public-mode`), y una ficha pedida antes deja de valer.
- **Lo que no cambia.** Los apuntes, los recordatorios, el gasto, el nivel de iniciativa y el modo de actividad se guardan en el archivo del privado. El archivo público tiene tabla de apuntes, pero nadie apunta en ella.

## Nota 2026-12-08 (2) — la copia lleva los dos almacenes (ME-4)

Cumple el [ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §9. El procedimiento está en [`RESTORE.md`](../../RESTORE.md).

- **Copiar.** `npm run backup` saca la instantánea del privado y, si su archivo existe, la del público (`memory-public.db`), las dos antes del volcado de Letta. Sin el archivo público la copia se hace igual y no queda parcial: el manifiesto dice que no lo lleva y por qué.
- **El manifiesto sigue en el formato 1.** Gana un bloque `publicMemory` y, si procede, una entrada en `files`. Una copia anterior a esta nota, sin ese bloque, se ensaya y se restaura como antes. Un manifiesto que diga una cosa en el bloque y otra en la lista de archivos se rechaza. `last-backup.json` no cambia.
- **Ensayar.** `npm run backup:check` abre también el público, comprueba sus turnos contra el manifiesto y que los dos almacenes están separados: no son el mismo archivo, no anotan el mismo agente de Letta y no comparten el `id` de ningún turno.
- **Restaurar.** `npm run backup:restore` con `-Memory` pone los dos archivos, cada uno con lo anterior apartado en `antes-<fecha>`, y repite la comprobación de separación sobre lo restaurado. Si falla cualquiera de los dos, o la comprobación, vuelven los dos anteriores. Con una copia sin el público, el público que haya no se toca y la orden lo avisa.
- **Lo que no se ha probado.** Los tests usan bases de prueba en carpetas temporales. No se ha hecho una copia, un ensayo ni una restauración de verdad con los dos almacenes y un Letta con dos agentes, ni se ha pasado `npm run reindex-memory` por el archivo público.
