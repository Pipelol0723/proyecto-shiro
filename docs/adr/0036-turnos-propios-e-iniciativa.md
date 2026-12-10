# ADR 0036: Turnos propios e iniciativa — cola, `turnId` y hablar primero

- **Status**: Accepted (implementado; sin probar con la app real)
- **Fecha**: 2026-11-24
- **Decidido por**: Pipelol0723

> **Estado (2026-11-28):** el dueño aceptó la decisión el 2026-11-28, tal como
> estaba propuesta. **Sin implementar**: la cumplen los pasos IN-1 a IN-6 de la
> [vía de iniciativa](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos)
> del plan de mejora. La propuesta la escribió un agente el 2026-11-24 a partir
> de lo que el dueño decidió el 2026-11-19. La tabla «Qué viene del dueño y qué
> propone el agente» separa lo uno de lo otro; lo que propuso el agente quedó
> aceptado con el ADR.

## Contexto

Shiro solo existe cuando le hablan. El dueño quiere que también empiece ella:
que salude, avise, retome temas y proponga. El código de hoy no tiene por
dónde (comprobado sobre `develop` el 2026-11-24):

- **Todo turno nace de un `user:message`** y su lógica entera vive en ese
  manejador (`conversation-flow.ts`). Lo único que Shiro dice sin que le
  hablen es el aviso de self-dev: un texto que arma el código, con el tema y
  el enlace o el error, sin pasar por el modelo.
- **No hay cola.** Dos mensajes seguidos corren a la vez y el segundo no ve la
  respuesta del primero (R-061). El `turnId` existe desde P-16 solo para medir
  tiempos, y es opcional.
- **`llm:responded` sirve para tres cosas** (una respuesta, la frase de error
  y el aviso de self-dev) sin un campo que diga cuál es (R-093). El aviso se
  cruza con un turno en curso (R-092).
- **Un turno en vuelo no se puede parar**: `tts:cancel` solo corta el audio
  (R-094), y ni eso entre el texto y la voz (R-080).
- **El modelo no sabe qué hora es** ni cuánto hace del último mensaje, y su
  salida le obliga siempre a decir algo
  ([ADR 0014](0014-llm-structured-output-text-emotion.md)).
- **Los tokens gastados se suman y se tiran.** No hay contador ni tope.
- **El bus no distingue clientes**: la voz suena en todos los que no estén
  silenciados, y cualquiera puede emitir cualquier evento (lo cierra P-39).
- **La memoria entra en el contexto mezclada con las instrucciones** (lo
  cierra P-33, con el ADR 0031).

Lo que no sabemos y solo dirá el uso: cuánta iniciativa cansa, cuánto cuesta
de verdad un mes y si «la ventana está a la vista» basta como señal de que
hay alguien delante.

Este ADR absorbe el que el plan dejaba para después, «Turnos con identidad»,
y lo adelanta: sin cola ni `turnId`, un turno que empieza Shiro se mezclaría
con los del dueño.

## Decisión

**Vamos a hacer del turno una unidad con identidad, origen y una cola única
en el core-host, y a dejar que un turno nazca también del servidor: un «turno
propio», que abre un módulo de iniciativa a partir de lo que cuentan los
sentidos, dentro de un regulador y un tope de gasto, y que puede acabar en
silencio.**

### 1. El turno: identidad, origen y cola

Un turno va desde que algo pide que Shiro hable hasta que su respuesta está
entregada o se decide que no hay respuesta. **Entregado** quiere decir que el
texto ya salió por `llm:responded`; la voz viene después.

| Campo     | Valores                              | Qué es                                                                                                                                                 |
| --------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `turnId`  | Un identificador único               | Lo pone el core-host al aceptar el turno y va en todos los eventos que el core emite sobre él                                                          |
| `origin`  | `user`, `shiro` o `system`           | Quién lo abre: el dueño con un mensaje; Shiro, con un turno propio; o el sistema, con un texto que arma el código sin el modelo (el aviso de self-dev) |
| `trigger` | `sense` y `kind`, de listas cerradas | Solo en los turnos propios: qué lo disparó (§3)                                                                                                        |

**La cola es una sola y atiende un turno a la vez**, por este orden:

1. **Los turnos del dueño**, en orden de llegada. Ninguno se descarta.
2. **Los encargos** (§3), por orden de vencimiento. Ninguno se pierde. Si
   vencen varios a la vez, van en un solo turno.
3. **Los avisos del sistema.**
4. **Lo espontáneo**: como mucho un turno, y solo con la cola vacía. Si llega
   cualquier otra cosa mientras espera o piensa, se descarta.

Lo que eso implica:

- El mensaje del dueño se guarda en la memoria cuando empieza su turno, no al
  llegar. Así el segundo mensaje ve la respuesta del primero, y el primero no
  ve al segundo.
- **Si llega un mensaje del dueño y un turno propio todavía no está
  entregado, ese turno se cancela sin decir nada.** Un encargo cancelado así
  vuelve a la cola y se dice después.
- **Si llega cuando el texto ya está entregado**, el texto se queda y la voz
  se corta. Si la voz aún no se había emitido, no se emite. Vale para
  cualquier turno, y cierra R-080.
- **Un permiso pendiente no para la cola cinco minutos.** Si llega un mensaje
  del dueño mientras su turno anterior espera una aprobación, esa aprobación
  se da por rechazada; el turno acaba y después se atiende el mensaje nuevo.
- Para la cola, un turno acaba cuando acaba la parte del servidor, no cuando
  deja de sonar: un cliente silenciado nunca reproduce el audio.
- La cola es única porque el bus no distingue clientes. Cuando exista el
  `clientId` del ADR 0033, se parte por cliente.
- **Una sesión de self-dev no es un turno**: pararía la cola durante minutos.
  Lo son sus avisos hablados. Sus aprobaciones no llevan `turnId`.

Cada turno se anuncia con `turn:accepted`, al entrar en la cola, y con
`turn:ended`, que dice cómo acabó: `replied`, `silent`, `failed` o
`cancelled` (§11). El cliente muestra «pensando» desde el `turn:accepted` de
un turno del dueño; hoy espera a `router:routed`, y en ese hueco se podía
lanzar otro turno (R-121). Con un turno propio no muestra nada hasta que haya
texto: si Shiro decide callar, nadie lo nota.

### 2. Cancelar un turno

`turn:cancel` (cliente → core) para un turno, en la cola o en vuelo: aborta
la llamada al modelo, da por rechazada una aprobación pendiente, no empieza
ninguna herramienta más y no sintetiza la voz.

- Una herramienta que ya está en marcha termina: cortar una escritura a
  medias es peor. La cola se libera cuando termina.
- Un turno cancelado no pasa al otro modelo, y lo que llegue tarde de una
  llamada abortada se tira.
- El turno acaba como `cancelled`. El mensaje del dueño queda en la memoria;
  una respuesta que no llegó a entregarse no se guarda.
- Cancelar un turno que ya acabó, o que no existe, no hace nada.

Es lo que necesita un botón «Detener»; el botón es del rediseño. `tts:cancel`
sigue como está: corta la voz de una respuesta ya entregada.

### 3. Sentidos y disparos

Un **sentido** es una fuente de hechos: cuenta lo que pasa y nada más. No
abre turnos ni habla con el modelo. Un **disparo** es un hecho que el módulo
de iniciativa toma como motivo para hablar. Hay dos clases:

- **Encargo**: lo pidió el dueño de forma expresa. Se dice siempre.
- **Espontáneo**: lo empieza Shiro. Es lo que regulan el §6 y el §8.

| Sentido            | Hecho                                            | Cómo llega                            | Disparo (`kind`) | `trust`    | Clase      | Paso     |
| ------------------ | ------------------------------------------------ | ------------------------------------- | ---------------- | ---------- | ---------- | -------- |
| Reloj (`clock`)    | Hace mucho que nadie dice nada                   | Temporizador del módulo de iniciativa | `silence`        | `internal` | Espontáneo | IN-5     |
| Reloj (`clock`)    | Vence un recordatorio o un temporizador          | Tabla de recordatorios                | `reminder`       | `owner`    | Encargo    | IN-6     |
| App (`app`)        | Se abre la app                                   | Primera conexión de un cliente        | `greeting`       | `internal` | Espontáneo | IN-5     |
| App (`app`)        | El dueño vuelve tras un rato sin estar           | `presence:reported` (§4)              | `return`         | `internal` | Espontáneo | IN-5     |
| App (`app`)        | El dueño sugiere una forma del avatar (ADR 0035) | `avatar:suggest`                      | `avatar-suggest` | `owner`    | Encargo    | AV-5     |
| Memoria (`memory`) | Un tema quedó a medias o se acerca una fecha     | Lo define ME-0                        | Los define ME-0  | ME-0       | Espontáneo | Bloque 2 |

Cada disparo lleva, además de `sense` y `kind`:

- **`trust`**, quién está detrás: `owner` (el dueño lo pidió), `internal`
  (nace del reloj o de la app, sin texto de nadie) o `third-party` (algo que
  escribió otra persona: un correo, Discord, el chat de un directo, la
  memoria pública). **Ningún disparo `third-party` abre turno hasta IN-7**,
  que pone sus reglas. Un sentido que no declare su `trust` cuenta como
  `third-party`; esa regla es provisional hasta SE-0.
- **`importance`** (`low`, `normal`, `high`) y **`expiresAt`**: hasta cuándo
  tiene sentido decirlo.
- **Datos** de listas cerradas y números. El único texto libre es el de un
  recordatorio. Lo escribió el modelo cuando el dueño lo pidió, así que entra
  como dato delimitado y **nunca amplía lo que ese turno puede hacer**:
  `owner` decide que se diga, no da permisos.

Detalles de los disparos del bloque 1:

- `greeting` sale una vez por arranque del core-host, o tras un rato largo
  sin ningún cliente. Una reconexión no es abrir la app.
- `return` sale cuando la ventana vuelve a verse tras un rato sin verse o sin
  conexión (30 minutos por defecto).
- `silence` sale cuando pasa el intervalo del regulador sin que nadie diga
  nada.

Añadir un sentido es añadir una fuente que emite sus eventos tipados y sus
filas en la tabla de disparos. El contrato de los sentidos de fuera de la app
(el equipo, la música, el correo) es del ADR de SE-0.

### 4. Si hay alguien delante

El cliente cuenta de sí mismo tres cosas, con `presence:reported`: si su
ventana está a la vista (`visible`), si tiene la voz silenciada (`muted`) y si
el dueño tiene un mensaje a medias, escrito o dictándose (`composing`: un sí
o un no, nunca el texto). Lo manda al conectar y cuando cambia algo.

Es la primera señal del módulo de presencia del
[ADR 0035](0035-avatar-eleccion-de-modelo-en-caliente.md): hay una sola
presencia, y la completan AV-4 (dormida, modo de actividad) y SE-1 (si el
dueño está activo en el equipo). En el bloque 1 hay dos grados:

- **Conectado**: hay un cliente conectado.
- **Delante**: conectado y con la ventana a la vista. Es una señal floja: la
  ventana puede estar abierta con la silla vacía.

Hasta que un cliente recién conectado manda su primer informe, cuenta como
conectado, no delante y sin silenciar. Un `composing` que no cambia en dos
minutos deja de contar: una señal perdida no puede dejar muda a Shiro.

### 5. De un disparo espontáneo a un turno

Tres pasos, del más barato al más caro. La mayoría se quedan en el primero o
en el segundo.

1. **Reglas**, sin modelo y sin coste: las del §6.
2. **Juicio barato**, solo para los disparos que lo piden (en el bloque 1,
   `silence`): una pregunta corta a un modelo barato sobre si merece la pena
   decir algo ahora. Lo elige `initiative.judge` (`local`, `cloud` o `none`);
   por defecto, el local. Es el mismo patrón que el clasificador del router
   ([ADR 0015](0015-hybrid-router-classifier-llm-based.md)): con tiempo
   límite y, ante la duda o el fallo, la respuesta es no.
3. **El turno propio** (§7): el modelo que escribe. Todavía puede callar.

Un encargo se salta los dos primeros pasos.

### 6. Cuándo habla y cuándo calla

**Lo espontáneo** abre turno solo si se cumple todo esto. Si falla algo, se
descarta:

1. El regulador deja ese tipo de disparo (§8).
2. No se alcanzó el tope de gasto del mes (§9).
3. La cola está vacía.
4. El dueño está delante y no tiene un mensaje a medias.
5. No suena la voz de Shiro, y la voz no está silenciada.
6. Shiro está despierta y el dueño no puso el modo de juego ni el de directo
   (ADR 0035; llega con AV-4).
7. Pasó el intervalo mínimo desde el final de su último intento espontáneo,
   acabara como acabara (también cuenta un «no» del juicio barato).
8. **No insiste.** Un turno espontáneo entregado queda «sin respuesta» si el
   dueño no dice nada antes de que toque el siguiente. Cada uno sin respuesta
   duplica el intervalo; tras tres seguidos, Shiro no empieza nada más hasta
   que el dueño diga algo. Cualquier mensaje suyo pone la cuenta a cero. Los
   turnos que acabaron en `silent`, `failed` o `cancelled` no cuentan: el
   dueño no vio nada.

**Un encargo se dice siempre.** Lo único que cambia es cuándo y cómo.
Cuándo: manda la primera fila que se cumpla.

| Situación                                      | Cuándo se dice el encargo                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| No hay ningún cliente conectado                | Va a pendientes                                                           |
| El dueño puso el modo de directo               | Va a pendientes hasta que lo quite. D-0 decidirá si puede decirse en vivo |
| Hay un turno en curso, o suena la voz de Shiro | Cuando acabe                                                              |
| El dueño tiene un mensaje a medias             | Cuando lo mande o lo deje; como mucho, a los dos minutos                  |
| Nada de lo anterior                            | Ya                                                                        |

Cómo, cuando se dice. Estas tres cosas se suman:

- Si Shiro está dormida, el encargo la despierta.
- Si la voz está silenciada, sale solo como texto.
- Si no hay nadie delante (la ventana no está a la vista), se dice igual y
  además se queda en pendientes: Shiro lo recuerda una vez al volver.

**El ciclo de un encargo.** Cada uno tiene un id que se guarda. Se da por
dicho cuando su turno se entrega. Si el proceso se cae antes de anotarlo, se
dice otra vez al arrancar: mejor dos veces que ninguna. Si el dueño cancela el
recordatorio, sale de la cola y de pendientes; si lo que cancela es el turno
que lo estaba diciendo, el encargo vuelve a pendientes.

**Pendientes.** Lo que no pudo decirse se guarda con su importancia y su
caducidad. Cuando el dueño vuelve o abre la app, el módulo abre **un solo**
turno (`return` o `greeting`) con los pendientes que no han caducado: Shiro
los dice con sus palabras, lo más importante primero. Los caducados se borran
sin decirse.

- **En el bloque 1 solo los encargos llegan a pendientes.** Sus tres disparos
  espontáneos solo tienen sentido en el momento. Los tipos de los bloques 2 y
  3 (retomar un tema, proponer) sí se guardarán.
- Cada pendiente pasa por su regla: con el regulador en `off`, ese turno solo
  se abre si hay encargos y solo lleva encargos. Con un encargo dentro, el
  turno no puede acabar en silencio.
- Al arrancar, los recordatorios que vencieron con la app cerrada pasan a
  pendientes.
- La importancia solo ordena y fija la caducidad. Avisar por otro canal según
  la importancia (la notificación de Windows, el móvil) es de SE-2 y SE-6.

Los pendientes, los recordatorios, el gasto del mes, el nivel del regulador
elegido en la app y las cuentas de las reglas 7 y 8 se guardan en tablas
propias del mismo archivo SQLite que la memoria local. El core-host se apaga
con la app: sin guardarlas, cada arranque las pondría a cero. Y así la copia
y la restauración de P-11a las cubren sin tocarlas.

### 7. El turno propio por dentro

- **No pasa por el router.** El modelo se elige en la configuración
  (`initiative.voice`: `cloud` o `local`). Hoy, la nube: el modelo local se
  queda corto. Con el equipo nuevo, local.
- **Contexto.** A partir de IN-2, todos los turnos, también los del dueño,
  llevan como datos la fecha y la hora locales y cuánto hace del último
  mensaje del dueño. El turno propio añade su disparo, los pendientes y los
  últimos comentarios espontáneos de Shiro, para que no se repita. Ese bloque
  lo monta el servidor y va con el contexto, no en el prompt del personaje.
- **Salida que permite callar.** La respuesta estructurada del ADR 0014 gana
  un campo opcional, `silent`, que solo se ofrece en los turnos espontáneos.
  Con `silent` en verdadero no se emite ni se guarda nada y el turno acaba
  como `silent`. **Un texto vacío sin `silent` sigue siendo un fallo**
  (`empty`, nota del 2026-11-20 del ADR 0016): una respuesta cortada no es
  una decisión de callar.
- **Los campos nuevos de la respuesta quedan fijados aquí**, para no tocar el
  ADR 0014 tres veces: `silent` (este ADR), y `form` y `sleep`, cuyo
  significado es el del ADR 0035 §4 y que implementa AV-5. Un valor ausente o
  no válido no cambia nada, como ya pasa con la emoción. La excepción es la
  del ADR 0035: en el turno `avatar-suggest`, `form` es obligatorio. P-31c
  cambiará cómo viajan, no qué son.
- **Fallo en silencio.** Si un turno espontáneo falla, no hay frase de error,
  ni aviso al dueño, ni paso al otro modelo: queda una línea en el log y
  `turn:ended` con `failed`. No se reintenta, y cuenta para el intervalo. Si
  no, un proveedor caído haría que Shiro lo intentara sin parar.
- **Un encargo no se pierde.** Si falla el modelo, un recordatorio se dice
  con un texto fijo («Recordatorio: …») en ese mismo turno, marcado como
  `fallback`. Una sugerencia de forma sin modelo sigue la regla que el ADR
  0035 §4 ya tiene para cuando no hay LLM.
- **Sin herramientas.** Hasta IN-8, un turno propio no recibe ninguna, ni las
  de lectura: su contexto lleva la memoria, que todavía no está separada de
  las instrucciones, y puede no haber nadie mirando. Los tres modos de
  autonomía son de IN-8.
- **Marca de origen.** `llm:responded` lleva `origin` y `trigger`, y la
  entrada que se guarda en la memoria los lleva en sus metadatos. La app
  etiqueta el mensaje y distingue un aviso que pidió el dueño de algo que
  Shiro dijo por su cuenta; en el contexto de los turnos siguientes consta
  igual. Un turno propio no crea ninguna entrada del dueño.

### 8. El regulador

Un solo ajuste, `initiative.level`, con cuatro niveles. Regula lo espontáneo;
los encargos se dicen en cualquier nivel, también con `off`.

| Nivel               | Qué empieza Shiro por su cuenta                           | Intervalo mínimo entre dos intentos espontáneos |
| ------------------- | --------------------------------------------------------- | ----------------------------------------------- |
| `off` (por defecto) | Nada                                                      | —                                               |
| `low`               | Saluda al abrir la app                                    | 3 h                                             |
| `normal`            | Además, saluda al volver y comenta tras un silencio largo | 1 h                                             |
| `high`              | Lo mismo, más a menudo                                    | 20 min                                          |

- **Ajuste fino**: `initiative.min_interval_minutes` y un interruptor por tipo
  de disparo (`initiative.kinds`) mandan sobre lo que fija el nivel. Sobre
  `off` no manda nada: con `off` no hay nada espontáneo.
- Se cambia desde la app (`initiative:set`); el core anuncia el nivel vigente
  (`initiative:changed`). Lo elegido en la app se guarda y manda sobre el
  YAML, que solo da el valor inicial.
- Los bloques siguientes añaden tipos (retomar, opinar, proponer) y dicen en
  qué nivel entra cada uno.
- Los números de esta tabla y los del §3 y el §6 son un punto de partida: van
  en la configuración y se afinan con el uso.

### 9. Gasto y tope

- Cada turno anota lo que gastó: tokens de entrada y de salida por modelo
  (hoy `tokensUsed` es una suma) y voz por proveedor. Se anota toda llamada
  que el proveedor cobra: también el juicio barato y las que fallan o se
  cancelan, cuando el proveedor dice lo que consumieron.
- Se pasa a dólares con una tabla de precios que vive en la configuración,
  con la fecha en que se comprobó. Es una estimación: manda la factura del
  proveedor. El modelo local cuenta tokens y cuesta cero.
- Se guarda por mes y por origen: turnos del dueño y turnos propios.
- **El tope es de los turnos propios**, encargos incluidos:
  `initiative.monthly_cap_usd`, 10 por defecto. Los turnos del dueño se
  cuentan y se enseñan, y nunca se bloquean.
- **Alcanzado el tope:** no hay más turnos espontáneos hasta el mes siguiente
  o hasta que el dueño lo suba. Los encargos se siguen diciendo, sin gastar:
  con texto fijo, sin modelo y con la voz del sistema, que es gratis (si no
  la hay, solo como texto).
- El tope se comprueba antes de abrir cada turno, así que puede pasarse en lo
  que cueste el turno que lo cruza.
- La app enseña siempre lo gastado y el tope (`usage:reported`). En el bloque
  1 el tope se cambia en la configuración; desde la app, con el rediseño.

### 10. Una sola voz

La iniciativa da por hecho **un solo cliente de escritorio**. Sin clientes
conectados, lo espontáneo no se abre y los encargos van a pendientes. Con dos
o más no se garantiza nada: la voz suena en todos los que no estén
silenciados, como hoy, y de `presence:reported` vale el último recibido.
Elegir qué cliente habla es del protocolo multicliente (ADR 0033), que sigue
en espera.

### 11. Eventos

Nuevos:

| Evento               | Sentido         | Contenido                                                          | Cuándo                                     |
| -------------------- | --------------- | ------------------------------------------------------------------ | ------------------------------------------ |
| `turn:accepted`      | core → clientes | `turnId`, `origin`, `trigger` si es propio y `messageId` si lo hay | Al entrar el turno en la cola              |
| `turn:ended`         | core → clientes | `turnId`, `origin`, `outcome`                                      | Al acabar                                  |
| `turn:cancel`        | cliente → core  | `turnId`                                                           | Al pedir que pare                          |
| `presence:reported`  | cliente → core  | `visible`, `muted`, `composing`                                    | Al conectar y cuando cambia algo           |
| `initiative:set`     | cliente → core  | `level`                                                            | Al cambiar el ajuste en la app             |
| `initiative:changed` | core → clientes | `level`, y si se alcanzó el tope                                   | Al cambiar, y cuando un cliente se conecta |
| `usage:reported`     | core → clientes | El mes, lo gastado por origen y el tope                            | Al conectar y tras cada turno con gasto    |

Cambian:

- `user:message` gana `messageId`, opcional: un id que pone el cliente y que
  vuelve en `turn:accepted`, para saber qué turno es el de cada mensaje.
- `llm:responded`: `turnId` pasa a ser obligatorio; gana `origin`, `trigger`
  (en los turnos propios) y `fallback` (verdadero cuando el texto es una
  frase fija por un fallo). `tier` pasa a ser opcional: falta cuando el texto
  no lo escribió un modelo; hoy el aviso de self-dev dice `cloud` sin serlo.
  Con eso se distinguen los tres usos de R-093. Con AV-5 llevará también
  `form` y `sleep`.
- `router:routed`, `llm:failed` y `tts:audio` ganan `turnId`. `turn:measured`
  gana `origin`, y su `tier` también pasa a ser opcional.
- `tool:requires-approval` gana `turnId` cuando la petición es de un turno;
  las de self-dev no lo llevan.
- Los eventos que emite el cliente se enlazan con su turno por lo que ya
  llevan: `tts:audio-started`, `tts:audio-ended` y `tts:cancel` por el
  `audioId`, y `tool:approval` por el `requestId`.

Todos llevan `userId`, como los demás. Los eventos de recordatorios los define
IN-6.

**Ningún evento deja que un cliente abra un turno propio con texto suyo.** Un
turno propio nace dentro del core-host; lo único que un cliente aporta son
valores de listas cerradas y síes o noes, nunca texto que llegue al modelo.

### 12. Enmiendas que anuncia

Cada una viaja como nota fechada en el PR del paso que la cumple, como pide
la vía de iniciativa del plan.

| ADR                                                                      | Qué cambia                                                                                                                      | Paso       |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| [0014](0014-llm-structured-output-text-emotion.md)                       | La respuesta gana `silent`; `form` y `sleep` quedan reservados                                                                  | IN-4; AV-5 |
| [0015](0015-hybrid-router-classifier-llm-based.md)                       | El turno propio no pasa por el router                                                                                           | IN-4       |
| [0016](0016-pipeline-conversational-wiring.md)                           | El turno sale de su manejador a una función propia, con cola y cancelación; el mensaje del dueño se guarda al empezar su turno  | IN-1       |
| [0016](0016-pipeline-conversational-wiring.md)                           | Errores según el origen: un turno espontáneo que falla no dice la frase de error ni pasa al otro modelo                         | IN-4       |
| [0020](0020-tts-elevenlabs-systemtts-fallback-y-multidevice-diferido.md) | La voz de un turno que el dueño ya dejó atrás no se emite                                                                       | IN-1       |
| [0020](0020-tts-elevenlabs-systemtts-fallback-y-multidevice-diferido.md) | La iniciativa da por hecho un solo cliente con voz                                                                              | IN-5       |
| [0022](0022-shiro-agentic-tools-fs-shell.md)                             | Una aprobación pendiente se da por rechazada si el turno se cancela o si llega otro mensaje del dueño                           | IN-1       |
| [0022](0022-shiro-agentic-tools-fs-shell.md)                             | Un turno propio no recibe herramientas hasta IN-8                                                                               | IN-4       |
| [0023](0023-shiro-self-improvement-propose-only.md)                      | Sus avisos hablados pasan a ser turnos del sistema, en la cola                                                                  | IN-1       |
| [0023](0023-shiro-self-improvement-propose-only.md)                      | Existe ya algo de fondo, la iniciativa, que ni vigila el repositorio ni arranca self-dev                                        | IN-4       |
| [0023](0023-shiro-self-improvement-propose-only.md)                      | Shiro puede proponer de palabra, por su cuenta, una mejora de sí misma. Arrancar self-dev sigue siendo del dueño                | IN-9       |
| [0035](0035-avatar-eleccion-de-modelo-en-caliente.md)                    | El módulo de presencia recibe su primera señal, `presence:reported`, antes de AV-4                                              | IN-2       |
| [0035](0035-avatar-eleccion-de-modelo-en-caliente.md)                    | Un encargo que vence también despierta a Shiro                                                                                  | AV-4       |
| [0035](0035-avatar-eleccion-de-modelo-en-caliente.md)                    | El turno de una sugerencia de forma es un encargo de este ADR; sin modelo, o con el tope alcanzado, vale su regla de transición | AV-5       |

### 13. Qué queda fuera

- Los sentidos de fuera de la app y su contrato (SE-0).
- La memoria con tipos y la memoria pública (ME-0), y con ellas retomar
  temas. ME-0 dice qué `trust` tiene lo que nace de la memoria privada.
- Opinar, proponer, los tres modos de autonomía y las reglas del contenido de
  terceros (bloque 3).
- **Qué pasa con un permiso cuando no hay nadie delante.** En el bloque 1 no
  puede darse: un turno propio no tiene herramientas. Lo decide IN-8; el plan
  ya prevé que caduque pronto y se descarte, sin entrar en el reenvío de P-27.
- Que Shiro decida dormirse o callarse un rato (IN-10 y AV-5).
- Avisar por otros canales según la importancia (SE-2 y SE-6).
- Qué cliente habla cuando hay varios (ADR 0033).
- Quién puede emitir cada evento (P-39) y el token del bus (P-40).
- El aspecto definitivo de todo esto en la app: llega con el rediseño. El
  bloque 1 pone un ajuste y una etiqueta en las pantallas de hoy.
- Los directos (D-0).

### Qué viene del dueño y qué propone el agente

| Punto                           | Del dueño (2026-11-19)                                                      | Propuesta del agente                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Que Shiro empiece               | Sí, y «mucha más iniciativa»                                                | —                                                                                                              |
| De dónde nace un turno suyo     | Reloj y recordatorios, la app y su memoria; después, por fases, lo de fuera | Sentidos que solo cuentan y un módulo que decide; la tabla de disparos                                         |
| Añadir una fuente               | Tiene que ser fácil                                                         | Una fuente con eventos tipados más sus filas en la tabla                                                       |
| Frecuencia                      | Alrededor de una vez por hora, ajustable                                    | Cuatro niveles; `normal` es 1 h, `low` 3 h y `high` 20 min                                                     |
| Si no está delante              | Lo guarda y lo dice al volver                                               | Pendientes con importancia y caducidad; un solo turno al volver. **En el bloque 1 solo se guardan encargos**   |
| Quién piensa esos turnos        | Ajustable y mixto; hoy Claude, después local                                | Dos ajustes: el juicio barato (local) y el que escribe (nube)                                                  |
| Tope de gasto                   | Entre 10 y 25 USD al mes                                                    | 10 por defecto; corta lo espontáneo; los turnos del dueño nunca se bloquean                                    |
| Encargos frente a lo espontáneo | —                                                                           | Lo que pidió el dueño se dice siempre: con `off` y, sin gastar, con el tope alcanzado                          |
| Encargo con la ventana oculta   | —                                                                           | Se dice en su momento y, además, Shiro lo recuerda al volver                                                   |
| Encargo en directo              | —                                                                           | Espera a que acabe el directo, hasta que D-0 decida otra cosa                                                  |
| No insistir                     | —                                                                           | El intervalo se duplica sin respuesta; tras tres, espera al dueño. Sale de la propuesta de diseño              |
| Despertar                       | —                                                                           | Un encargo que vence despierta a Shiro. Amplía «despierta con cualquier interacción», aceptado con el ADR 0035 |
| Cuánto cuesta decidir           | —                                                                           | Reglas, juicio barato y solo entonces el modelo que escribe                                                    |
| Una sola voz                    | —                                                                           | Un solo cliente de escritorio; con dos, sin garantías                                                          |
| Cola                            | —                                                                           | Única; el dueño va primero, y sus mensajes en orden y sin descartar ninguno                                    |
| Permiso pendiente               | —                                                                           | Otro mensaje del dueño lo da por rechazado, para no parar la cola cinco minutos                                |
| Herramientas en un turno propio | Tres modos                                                                  | Por defecto el limitado (ya propuesto en el plan). Ninguna hasta que existan los modos (IN-8)                  |
| Dónde se guarda                 | —                                                                           | En el archivo de la memoria local, para que la copia lo cubra                                                  |

## Alternativas consideradas

- **Disfrazar el turno propio de mensaje del dueño** (un `user:message` con
  una instrucción interna). Es lo más barato de escribir. Descartado: queda en
  la memoria como si lo hubiera dicho el dueño, pasa por el router, obliga a
  responder, y cualquier cliente podría fabricarlo.
- **Seguir sin cola** y fiarse de que la interfaz bloquea la entrada.
  Descartado: con los turnos propios hay una segunda fuente que la interfaz
  no controla.
- **Que el último mensaje del dueño cancele al anterior**, en vez de
  esperar. Descartado: se pierden mensajes suyos sin avisar. Para parar un
  turno está `turn:cancel`.
- **Una cola por cliente ya.** Descartado: el bus todavía no distingue
  clientes. Partir la cola única más adelante no rompe nada.
- **Frases escritas y un planificador sin modelo**, como las compañeras de
  escritorio sin IA. Descartado como mecanismo principal: no es su voz ni
  sabe de qué se habló. Se queda como respaldo de los encargos.
- **Una sola llamada cara que decide y escribe.** Descartado para los
  disparos periódicos: casi siempre la respuesta es callar, y se pagaría
  entera cada vez.
- **Que el modelo se programe a sí mismo** cuándo volver a despertarse.
  Descartado por ahora: el gasto y el comportamiento dejan de ser
  predecibles y no se pueden probar con una tabla de casos.
- **La iniciativa en el cliente**, con temporizadores en la app. Descartado:
  el cerebro vive en el core-host y los clientes son delgados; un segundo
  cliente la duplicaría.
- **Un tope sobre todo el gasto.** Descartado: el presupuesto de su
  iniciativa no puede dejar al dueño sin poder hablar con ella.
- **Decir un encargo solo si hay alguien delante.** Descartado: un
  temporizador que no suena porque la ventana está minimizada no sirve. Se
  dice y, por si nadie lo oyó, se recuerda al volver.

## Consecuencias

### Positivas

- Shiro puede hablar primero sin dejar de ser predecible: una tabla de
  disparos, unas reglas y un regulador se prueban con casos.
- Los turnos dejan de mezclarse, y el segundo mensaje ve la respuesta del
  primero.
- Se puede parar un turno, y un evento dice ya de qué turno es y quién lo
  abrió.
- El gasto queda a la vista, y el de su iniciativa tiene techo.
- AV-5 no construye otro turno desde el servidor: usa este.

### Negativas / Riesgos

- Dos mensajes seguidos del dueño tardan más: el segundo espera.
- **«Delante» es una señal floja** hasta SE-1: a veces hablará a una silla
  vacía y dará por dicho lo que nadie oyó.
- Con dos clientes abiertos el comportamiento no está definido.
- En el bloque 1 Shiro habla pero no hace: sin herramientas hasta IN-8.
- **Lo que dice un turno propio sale de su memoria, que es privada.** Puede
  decirlo en voz alta con otra persona en la habitación, y va al proveedor
  del modelo y al de la voz, como cualquier turno. En el modo de directo no
  hay nada espontáneo.
- **La memoria sigue entrando sin separar de las instrucciones** hasta P-33.
  Un recuerdo envenenado puede hacer que Shiro diga algo por su cuenta, y eso
  que dice se guarda y entra en el contexto de turnos posteriores, también de
  los del dueño, que sí tienen herramientas. Es el mismo riesgo que ya tiene
  cualquier respuesta suya.
- **Cualquier programa del equipo que llegue al bus** puede fingir la
  presencia, cambiar el regulador, cancelar turnos o sugerir formas, y con
  eso provocar llamadas de pago hasta el tope. No es una exposición nueva: hoy
  ya puede mandar mensajes como si fuera el dueño, y esos no tienen tope. Lo
  cierran P-39 y el token (P-40).
- El coste es una estimación con precios que hay que mantener al día.
- Vaciar la memoria local borra también los recordatorios y los pendientes.
- Los eventos cambian de forma: cliente y servidor tienen que actualizarse a
  la vez. Hoy van siempre juntos; con un segundo cliente hará falta la versión
  del protocolo del ADR 0033.

### Neutrales

- `llm:responded` sigue llamándose así aunque lleve un texto que no escribió
  el modelo.
- El módulo de iniciativa vive en el core-host junto al pipeline, no como un
  slot intercambiable: no hay dos implementaciones entre las que elegir.
- Un mensaje del dueño que espera en la cola no está guardado todavía: si el
  proceso se cae en esos segundos, se pierde con la cola.

## Notas de implementación

- `packages/core-host/src/pipeline/`: la función del turno, la cola y la
  cancelación (IN-1). Antes, la red de tests del turno (P-30).
- `packages/core-host/src/initiative/`: disparos, reglas, pendientes y
  regulador (IN-4 a IN-6). Su bloque `initiative:` de la configuración se
  valida con zod en la parte de Node, como `selfdev:`.
- `packages/core/src/types/events.ts`: los eventos del §11.
- `packages/core/src/interfaces/ILLMModule.ts`: tokens de entrada y de salida
  por separado, `silent` y el bloque de fecha y hora.
- `packages/desktop/src/state/`: `turn:accepted` en lugar de `router:routed`
  para «pensando», `presence:reported`, la etiqueta de origen y el ajuste.
- El PR de IN-4 añade la fila de los turnos propios a la tabla SEC-xx.

## Referencias

- [Vía de iniciativa del plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos)
  y la [propuesta de vida propia](../design/propuesta-vida-propia.md).
- [Revisión de 2026-11](../revision-estado-2026-11.md): R-061, R-080, R-092,
  R-093, R-094 y R-121.
- ADR [0014](0014-llm-structured-output-text-emotion.md),
  [0015](0015-hybrid-router-classifier-llm-based.md),
  [0016](0016-pipeline-conversational-wiring.md),
  [0020](0020-tts-elevenlabs-systemtts-fallback-y-multidevice-diferido.md),
  [0022](0022-shiro-agentic-tools-fs-shell.md),
  [0023](0023-shiro-self-improvement-propose-only.md) y
  [0035](0035-avatar-eleccion-de-modelo-en-caliente.md).
- [Biblia del personaje](../design/shiro-character-bible.md): serena,
  reservada y de pocas palabras. «No insiste» es lectura de la propuesta de
  vida propia.

## Nota 2026-12-02 — empieza IN-1

- **Hecho:** la cola de turnos del §1, con `turn:accepted` y `turn:ended`. Los turnos del dueño pasan por ella, su mensaje se guarda al empezar el turno y un permiso pendiente se retira si llega otro mensaje suyo.
- **Hecho:** los eventos de un turno llevan su `turnId` (§11): `router:routed`, `llm:responded`, `llm:failed`, `tts:audio`, `turn:measured` y la petición de permiso que nace de un turno. `llm:responded` y `turn:measured` dicen el origen. La frase de error va marcada con `fallback` y sin modelo, y la medición de un turno en el que no contestó ningún modelo tampoco dice ninguno.
- **Precisiones al implementarlo**, dentro de lo que el §1 y el §2 dejaban abierto:
  - Un turno cancelado mientras espera conserva su sitio en la cola: su `turn:ended` sale cuando le toca.
  - Un turno que empieza con otro mensaje del dueño ya esperando se trata como si ese mensaje hubiera llegado con él en marcha.
  - Al cerrar el servidor, los turnos que esperaban se descartan sin `turn:ended`.
- **Riesgo que trae la cola:** un turno que se cuelga para todo lo que viene detrás, y antes solo se paraba él. Lo acotan el tope de cada llamada al modelo (60 segundos el local; 2 minutos la nube, más si se le pide una respuesta más larga) y `turn:cancel`.
- **Hecho:** los avisos hablados de self-dev son turnos del sistema y pasan por la cola (nota de esta fecha en el [ADR 0023](0023-shiro-self-improvement-propose-only.md)). La cola la crea el arranque del servidor y la comparten los turnos del dueño y los avisos.
- **Hecho:** los módulos de modelo aceptan una señal que corta la llamada (`signal` en `LLMRequest`, §2). Con la señal ya disparada no llaman al proveedor. Si se dispara con la llamada en marcha, la abortan y fallan en el acto, y ese fallo no cuenta como tiempo agotado. El bucle de herramientas de la nube deja terminar la herramienta que corre y no empieza otra ni da otra vuelta.
- **Hecho:** `turn:cancel` (§2). Lo escucha la cola. Un turno cancelado corta su llamada al modelo, retira su permiso pendiente, no empieza más herramientas, no pasa al otro modelo, no dice la frase de error y acaba como `cancelled`. El mensaje del dueño queda en la memoria; una respuesta que no llegó a entregarse, no.
- **Precisiones al implementar `turn:cancel`:**
  - Cancelado con el texto ya entregado, el texto y su copia en la memoria se quedan, la voz no sale y el turno acaba como `cancelled`. El servidor emite `tts:audio-ended` para que el cliente deje de esperar esa voz. Con la voz ya emitida, cancelar el turno no hace nada: para eso sigue `tts:cancel`.
  - Lo que no llegó a intentarse no deja nota en la memoria: ni el permiso retirado ni las herramientas que no empezaron. La herramienta que ya corría termina y queda anotada.
  - Vale para cualquier turno, también para los avisos del sistema.
  - El evento lleva `userId`, como todos, pero no se compara con el del turno: el bus todavía no distingue clientes (§1).
- **Hecho:** la voz de un turno que el dueño dejó atrás no se emite (§1; nota del 2026-12-03 en el [ADR 0020](0020-tts-elevenlabs-systemtts-fallback-y-multidevice-diferido.md)). «Dejado atrás» es el turno que estaba en marcha cuando llegó otro mensaje del dueño, o que empezó con otro ya esperando: de varios mensajes seguidos, solo la respuesta al último sale con voz (un mensaje cancelado mientras esperaba no cuenta).
- **Hecho:** el cliente de escritorio sigue los turnos (§1 y §11). Muestra «pensando» desde el `turn:accepted` de un turno del dueño, cierra sola la ventana de un permiso cuando acaba el turno que lo pidió y no reproduce la voz de un turno que el dueño interrumpió.
- **IN-1 queda hecho (2026-12-03).** Sin probar con la app en marcha: el detalle y lo que falta por probar están en el [plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

## Nota 2026-12-04 — IN-2 queda hecho

Cumple el §4 y la parte de contexto del §7. El detalle y lo que falta por probar están en el [plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

- **Los datos del momento van al final del contexto de cada turno que llega al modelo**, detrás de lo que aporta la memoria: es lo que cambia en cada turno. Si la memoria no aporta nada, por vacía o por lenta, el contexto es solo ese bloque. Los avisos del sistema no llaman al modelo y no lo llevan.
- **«Cuánto hace del último mensaje»** se cuenta desde que empezó el turno anterior del dueño, que el servidor recuerda mientras sigue en marcha, y, en el primer turno tras arrancar, desde el mensaje del dueño más reciente entre los que ya lee de la memoria. No hay lecturas nuevas. Sin una fecha válida, esa línea no sale.
- **`visible` es la visibilidad de la página** que da el navegador (`document.visibilityState`): lo normal es que una ventana minimizada no cuente y que una tapada por otra sí, pero lo decide él. Es la «señal floja» que ya describe el §4.
- **El mensaje a medias deja de contar a los dos minutos de empezar**, aunque otro informe lo repita, y vuelve a contar si pasa por «no».
- **La presencia todavía no la usa nadie**: el servidor guarda el último informe, calcula «conectado» y «delante» cuando se le pregunta y lo expone en el arranque para IN-4 e IN-5. La nota que pedía la tabla de enmiendas para el [ADR 0035](0035-avatar-eleccion-de-modelo-en-caliente.md) va en este mismo PR.

## Nota 2026-12-05 — IN-3 queda hecho

Cumple la parte de contar y de enseñar del §9. Lo que pasa al alcanzar el tope (ni un turno espontáneo más y los encargos sin gasto) llega con el turno propio, en IN-4: hasta entonces el tope solo se informa. El detalle y lo que falta por probar están en el [plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

- **Los precios viven en la configuración** (`usage.prices`, con la fecha en que se comprobaron) y el tope en `initiative.monthly_cap_usd`. No hay precios en el código: una llamada de pago cuyo modelo no esté en la tabla se cuenta aparte, como «sin precio», y el informe lo dice. El precio de un modelo se busca por su nombre exacto y, si no está, por el prefijo más largo de la tabla; el de la voz, por proveedor.
- **El libro es una tabla propia, `usage_monthly`, en el SQLite de la memoria local** (§6), con su propia conexión. No toca la versión del esquema ni las tablas de la memoria. Lleva una fila por mes, origen, tipo, proveedor y modelo; el mes es el de la hora local.
- **Anotar nunca rompe un turno.** Si una anotación falla, se avisa una vez y los informes salen marcados como incompletos hasta que el servidor se reinicie: la marca vive en memoria, no en el libro. Leer sí puede fallar, y decide quien pregunta: IN-4 podrá negarse a abrir un turno propio sin ese dato.
- **La voz se anota cuando el proveedor contesta**, la espere o no el turno; si llega con el turno ya cerrado, sale en el informe siguiente. Una llamada que falla o se corta sin decir lo que consumió no se anota, como ya prevé el §9.
- **Las sesiones de self-dev anotan a nombre del dueño**, que es quien las aprueba, y los avisos del sistema van aparte. Ninguno de los dos cuenta para el tope de los turnos propios.
- **`usage:reported` lleva algo más de lo que resumía la tabla de eventos**: si se alcanzó el tope, cuántas llamadas no tenían precio, si se perdió alguna anotación y la fecha de los precios.

## Nota 2026-12-07 — IN-4 queda hecho

Cumple el §7, el §8, la comprobación del tope del §9, la parte del §10 que toca al servidor (sin clientes conectados, lo espontáneo no se abre) y los eventos `initiative:set` e `initiative:changed` del §11. **El turno propio existe y todavía nada lo llama**: los disparos son de IN-5. El detalle y lo que falta por probar están en el [plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

- **Antes de abrirse comprueba cuatro cosas, por este orden:** que el regulador admite ese tipo de disparo, que los turnos propios no alcanzaron su tope del mes, que hay algún cliente conectado y que la cola está vacía. Si el libro de gasto no se puede leer o perdió alguna anotación, el estado del tope es «desconocido» y tampoco se abre: sin saber cuánto se lleva gastado, no se gasta más. Una llamada sin precio en la tabla cuenta cero y no vuelve «desconocido» el estado: con precios que falten, el tope se queda corto. Lo que el §9 dice de los encargos con el tope alcanzado (seguir diciéndolos sin gastar) llega con ellos, en IN-6. Lo que no se abre no emite nada; deja una línea `debug`.
- **Un turno propio se descarta por tres cosas** mientras no ha entregado el texto: un mensaje del dueño, `turn:cancel` y cualquier otra entrada que llegue a la cola, como un aviso del sistema (el «cualquier otra cosa» del §1). Acaba como `cancelled`, sin texto y sin nada en la memoria. Con el texto ya entregado, solo el dueño o una cancelación le quitan la voz.
- **Callar y fallar no se ven en el chat.** Con `silent` el turno acaba como `silent`. Si el modelo falla o devuelve un texto vacío, acaba como `failed` con una línea `warn`: sin `llm:failed`, sin frase de error y sin probar el otro modelo. En los dos casos el turno se anuncia (`turn:accepted` y `turn:ended`) y lo que el proveedor diga que consumió se anota a nombre de Shiro, así que la cabecera de gasto sí puede moverse.
- **Su contexto es lo reciente de la memoria, los datos del momento y el bloque del turno propio**, con el motivo del disparo y lo último que dijo por su cuenta (hasta tres comentarios). No hay búsqueda por parecido: no hay mensaje al que parecerse. «Lo último que dijo» sale de esa misma ventana de lo reciente: un comentario que ya salió de ella no se le recuerda. «Cuánto hace del último mensaje» sale también solo de esa ventana, sin la marca que el servidor recuerda para los turnos del dueño: si en lo reciente no hay ningún mensaje suyo, esa línea no sale. Los pendientes, que el §7 pone en ese bloque, quedan para después: el plan los pone en IN-5 y sus primeros ocupantes, los encargos, son de IN-6.
- **La marca de origen va en tres sitios:** en `llm:responded` (`origin` y `trigger`), en los metadatos de la entrada de la memoria local y, como etiqueta, en Letta (nota del 2026-12-05 en el [ADR 0017](0017-memoria-persistente-local-y-letta.md)). A Letta solo va el origen, no el disparo. El escritorio etiqueta esas líneas «por su cuenta», también tras recargar, con lo que lee de la memoria local; el modelo las ve como «Shiro (por su cuenta)», vengan de lo reciente o de la búsqueda de Letta.
- **El nivel elegido en la app se guarda en una tabla propia, `initiative_settings`, del SQLite de la memoria local** (§6), como el libro de gasto: la copia y la restauración lo cubren, y borrar la memoria no lo borra. Manda sobre el del archivo. Si lo guardado no se puede abrir o leer, ese arranque va con la iniciativa apagada: no se sabe si el dueño la apagó. Si lo guardado no es un nivel de la lista, se ignora y vale el del archivo. Y si un nivel nuevo no se puede guardar, vale hasta que el servidor se reinicie.
- **`initiative:changed` lleva el nivel y si se alcanzó el tope**, no el ajuste fino, que solo vive en el archivo. Con el estado del tope desconocido dice que no se alcanzó, aunque el turno tampoco se abre: la app no distingue ese caso. El escritorio no mueve la marca del nivel hasta que el servidor contesta.
- **El bloque `initiative:` es estricto:** una clave que no existe detiene el arranque, porque una errata en un interruptor dejaría encendido lo que el dueño quiso apagar.
- **El intervalo mínimo entre intentos lo calcula el regulador y todavía no lo aplica nadie:** lo necesita quien dispara, que es IN-5. También quedan para IN-5 el juicio barato (§5) y las reglas de presencia (§4 y §6), y para IN-6, los encargos.
- **Las enmiendas que el §12 pedía a este paso están en sus ADR**, como notas fechadas: 0014 (callar), 0015 (sin router), 0016 (errores según el origen), 0022 (sin herramientas) y 0023 (ya hay algo de fondo). La fila de los turnos propios en la [tabla de seguridad](../security-review-2026-07.md) es SEC-19.

## Nota 2026-12-07 — IN-5: los disparos de hablar primero

Cumple el §3 (los tres disparos del bloque 1), el §5 y las reglas 4, 5, 7 y 8 del §6. La regla 6 llega con AV-4. La enmienda que el §12 pedía para el [ADR 0020](0020-tts-elevenlabs-systemtts-fallback-y-multidevice-diferido.md) va en este mismo PR. La iniciativa sigue apagada por defecto.

- **Los tres disparos no llegan a pendientes.** Lo dice el §6: en el bloque 1 solo los encargos se guardan, y los encargos son de IN-6. La fila del plan de mejora juntaba las dos cosas («si el dueño no está, lo guarda… y lo dice al volver»); manda este ADR. Un saludo, una vuelta o un comentario que no puede decirse en el momento se descarta.
- **Los disparos se miran cada cinco segundos**, no en el instante de la conexión: un cliente recién conectado no cuenta como «delante» hasta su primer informe de presencia (§4), y el transporte no avisa de las desconexiones. El saludo espera a la primera vez que el dueño está delante y ahí se intenta una sola vez, se diga o no. Si coinciden saludo y vuelta, sale el saludo.
- **Los ratos que el §3 dejaba sin cifra** viven en la configuración: `initiative.greeting_after_minutes` (240: cuánto sin ningún cliente para volver a saludar) e `initiative.return_after_minutes` (30, el del §3).
- **El juicio barato** lo elige `initiative.judge` (§5) y espera `initiative.judge_timeout_seconds` (30). Solo pasa por él el silencio. Agotado el plazo la respuesta es no, pero la petición no se corta, como en el clasificador del [ADR 0015](0015-hybrid-router-classifier-llm-based.md): cortarla cancela la carga del modelo local. Mientras no acabe, no se lanza otra. Su gasto se anota a nombre de Shiro (§9). Tras un sí se vuelven a mirar las reglas, porque mientras se esperaba el dueño pudo ponerse a escribir; y si en ese rato dijo algo, el comentario se descarta: ya no hay silencio.
- **Qué es un intento (regla 7):** empieza cuando se pregunta al juicio o cuando el turno se abre, y su final se anota acabe como acabe. Un disparo que las reglas descartan antes no cuenta: no costó nada.
- **Sin respuesta (regla 8):** suma uno cada turno espontáneo entregado sin que el dueño diga nada desde que empezó el intento. El intervalo es el mínimo del regulador por dos elevado a esa cuenta; a la tercera, nada más hasta que el dueño diga algo. «El dueño dice algo» es cualquier turno suyo que entra en la cola, escrito o dictado.
- **Las cuentas de las reglas 7 y 8** van en una tabla propia, `initiative_pacing`, en el SQLite de la memoria local (§6). Si no se puede leer o escribir, se avisa y siguen en memoria hasta que el servidor se apague.
- **«Ya suena su voz» (regla 5)** lo lleva el servidor con los eventos de voz; el detalle está en la nota del ADR 0020.
- **Un reloj que retrocede no dispara por sí solo ni la vuelta ni el silencio** (un saludo que ya tocaba sale igual), y una marca de «último intento» en el futuro no cuenta.
- **IN-5 queda hecho (2026-12-07).** Sin probar con la app en marcha: el detalle y lo que falta por probar están en el [plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

## Nota 2026-12-07 — IN-6: recordatorios y temporizadores

Cumple el disparo `reminder` del §3, los encargos del §6 (cuándo se dicen, su ciclo y los pendientes), «un encargo no se pierde» del §7 y los encargos sin gasto del §9. La enmienda del [ADR 0022](0022-shiro-agentic-tools-fs-shell.md) (tres herramientas `auto`) va en este mismo PR. **Los recordatorios se dicen en cualquier nivel de iniciativa, también con `off`.**

- **No estrena ningún evento.** El §11 dejaba «los eventos de recordatorios» para este paso y no han hecho falta: se crean y se cancelan con herramientas, y se dicen en un turno como los demás.
- **Tres herramientas para el modelo:** `reminders:create`, `reminders:list` y `reminders:cancel`. Un temporizador es un recordatorio creado con una duración. Solo las recibe un turno del dueño que va a la nube: el modelo local no usa herramientas (ADR 0022 §5). Para que esa petición llegue a la nube, el filtro de palabras del router gana las de recordatorio («recuérdame», «temporizador», «alarma», «avísame»…). Si el turno se queda en el modelo local, Shiro no puede crear el recordatorio, aunque conteste que sí.
- **Tabla propia, `reminders`, en el SQLite de la memoria local** (§6), con su propia conexión, como el libro de gasto: la copia y la restauración la cubren. «Pendiente» es un estado de esa tabla, no otro almacén. Un recordatorio se borra cuando se dice o se cancela. Caben 100, de 200 caracteres y una línea cada uno, a un año vista como mucho. Sin poder abrir la tabla, ese arranque va sin recordatorios: ni herramientas ni avisos, y vaciar la memoria no los toca.
- **La caducidad sale de la importancia**, contada desde la hora del recordatorio: un día (`low`), siete (`normal`, por defecto) o treinta (`high`). Uno caducado se borra sin decirse.
- **Vaciar la memoria borra los recordatorios creados en ese periodo**, antes que los turnos: si no se pueden borrar, no se borra nada. Son dos borrados seguidos, no uno: si el que falla es el de los turnos, los recordatorios ya no están, y repetir la petición lo completa. La confirmación de la app cuenta turnos y no los menciona.
- **Todo turno que dice encargos lleva el disparo `reminder`**, también el de los pendientes a la vuelta. El §6 decía «(`return` o `greeting`)»: así el chat lo etiqueta «recordatorio» y el turno no pasa por el regulador, que con `off` no admite esos dos. Lo de «un solo turno» se cumple por el orden: los encargos se miran en la misma vuelta de cinco segundos que los disparos de IN-5 y antes que ellos, y encolan su turno en el acto; un saludo o una vuelta que tocaran en esa vuelta encuentran la cola ocupada y no se abren.
- **«Llegar» es un flanco:** el dueño está delante y en la vuelta anterior no lo estaba, o es la primera vuelta del servidor. Los pendientes solo se dicen ahí. La presencia se mira en cada vuelta: una ausencia más corta que una vuelta no cuenta como irse y volver. Si el dueño cancela el turno que los decía, vuelven a pendientes y no se le repiten hasta que se vaya y vuelva, o reinicie la app.
- **Un encargo se da por dicho cuando su texto sale** (§6), y «delante» se mira en ese momento. Si no había nadie delante (la ventana no estaba a la vista, o el cliente se desconectó a mitad), queda pendiente con la hora en que se dijo y se repite a la llegada.
- **A un turno de avisos solo lo paran el dueño o una cancelación.** Otro mensaje suyo antes del texto lo retira sin decir nada y se reintenta cuando la cola se vacía (§1). Con `turn:cancel` antes del texto, sus avisos vuelven a pendientes; con el texto ya entregado, están dichos y solo se corta la voz. Un aviso del sistema que llegue espera su turno: el «cualquier otra cosa» del §1 es para lo espontáneo.
- **El modelo no puede callar.** Si falla o devuelve un texto vacío, sale el texto fijo, marcado `fallback` (§7). Si su respuesta se salta algún aviso, ese se añade al final con el mismo texto fijo. Saber si se lo saltó es una comprobación barata de palabras, no una lectura. Se equivoca en los dos sentidos: un aviso dicho con otras palabras sale dos veces, y una respuesta que solo comparte palabras con el aviso lo da por dicho.
- **Con el tope alcanzado, o sin saber cuánto se lleva gastado** (§9): texto fijo, sin modelo, y la voz del sistema, que es gratis. Si esa voz no está, solo texto.
- **Diez avisos por turno como mucho.** Primero lo que vence, por su hora (§1); después los pendientes, lo más importante primero (§6). Los que no caben van en otro turno de la misma llegada, salvo que el primero falle o se cancele: entonces esperan a la siguiente.
- **Un turno de avisos que falla deja sus avisos en pendientes** hasta la próxima llegada: un fallo que se repite no abre un turno cada cinco segundos. Y si lo que falla es anotar el final de un aviso, se reintenta en cada vuelta y ese aviso no vuelve a ofrecerse hasta que la anotación entra.
- **En el contexto de los turnos siguientes** un recordatorio lleva su etiqueta, «Shiro (un recordatorio que pidió el usuario)», y no cuenta entre «lo último que dijiste por tu cuenta». Lo distingue la memoria local, que guarda el disparo; lo que vuelve de Letta por parecido solo lleva el origen y se sigue viendo como «por su cuenta».
- **El texto de un recordatorio lo escribió un modelo.** En el turno que lo dice entra como dato delimitado, entre comillas que no puede cerrar, con el aviso de que no es una orden (§3). Ese turno no lleva herramientas, como cualquier turno propio.
- **Lo que todavía no aplica:** la fila del modo de directo del §6 (llega con D-0) y despertar a Shiro (AV-4 y AV-5).
- **Límites conocidos:** una hora local que no existe por un cambio de hora se guarda desplazada, y la respuesta de la herramienta dice la hora guardada; cada turno del dueño que va a la nube lleva tres definiciones de herramienta más; con el tope a punto de cruzarse, un turno de avisos puede llamar al modelo una vez más (el estado del tope se mira al empezar el turno); y si el servidor se apaga mientras un aviso se está diciendo, se repite en el siguiente arranque.
- **IN-6 queda hecho (2026-12-07), y con él los pasos que cumplen este ADR.** Sin probar con la app en marcha: el detalle y lo que falta por probar están en el [plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).

## Nota 2026-12-08 — el tope de Shiro cubre también el repaso de los apuntes (ME-2)

Enmienda que anuncia el [ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §12 y que cumple su §3.

- **Qué cambia en el §9.** El tope `initiative.monthly_cap_usd` deja de ser solo de los turnos propios: cubre todo lo que Shiro gasta por su cuenta, y eso incluye el repaso que escribe los apuntes. El repaso no es un turno (no pasa por la cola ni dice nada), pero su gasto se anota en el origen `shiro` y cuenta para el mismo tope.
- **Con cualquier nivel de iniciativa.** El repaso corre también con la iniciativa apagada (ADR 0037 §3), así que desde ME-2 Shiro puede gastar con la iniciativa en «Apagada». Para que no gaste nada por su cuenta: `notes.reviewer: none`, o `local`, que no cuesta.
- **Con el tope alcanzado, o sin saber cuánto se lleva gastado**, no hay repaso en la nube hasta el mes siguiente o hasta que el dueño suba el tope. El repaso con el modelo local no mira el tope. Lo que lleve más de 7 días sin repasar se da por repasado.
- **Lo que no cambia.** Los turnos del dueño se cuentan y nunca se bloquean. La app sigue enseñando lo gastado por origen (`usage:reported`): el repaso sale sumado en lo de Shiro, sin desglose propio.

## Nota 2026-12-08 — los disparos de la memoria: retomar un apunte (ME-3)

Enmiendas que anuncia el [ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §12 y que cumple su §5.

- **Qué cambia en el §3.** La fila «Memoria» de la tabla, que esperaba a ME-0, son dos disparos espontáneos del sentido `memory`: `date` (hoy es una fecha apuntada, o pasó hace dos días o menos) y `topic` (a un tema abierto le toca). No tienen reloj propio: llegan por una consulta de la tabla de apuntes cuando ya hay una ocasión de decir algo (`greeting`, `return` o `silence`), y el turno se abre entonces por el apunte en vez de por el motivo genérico. Su `trust` es `internal`, que desde aquí admite también un apunte privado, con las condiciones del ADR 0037 §5.
- **Qué cambia en el §6.** Lo que este ADR dejó dicho de los tipos del bloque 2 («sí se guardarán») se cumple sin pendientes: el tema o la fecha que no pudo decirse sigue abierto en la tabla de apuntes y se mira otra vez en la siguiente ocasión. El turno de pendientes sigue siendo solo de los encargos. Un turno por un apunte es un turno espontáneo más: valen las mismas reglas, el mismo intervalo y la misma cuenta de turnos sin respuesta, y no sube la frecuencia, porque ocupa el sitio del saludo, de la vuelta o del comentario.
- **Qué cambia en el §8.** En `off` no hay disparos de la memoria, y en `low` tampoco, salvo que el ajuste fino los encienda; en `normal` y en `high` Shiro saca las fechas y retoma los temas. `initiative.kinds` gana `date` y `topic`, y para que salga un apunte hacen falta encendidos su tipo y la ocasión en la que sale.
- **El juicio barato (§5) recibe el apunte** y pregunta si sigue viniendo a cuento. Un «no» aplaza ese apunte un día y gasta la ocasión. Con `initiative.judge: none` no se pregunta a nadie.
- **Una decisión del agente, a revisar por el dueño.** El §5 dice que, ante la duda o el fallo del juicio, la respuesta es no. Para un apunte, el fallo (el modelo no contesta, se agota el plazo) no cuenta como un «no»: el apunte no se aplaza y la ocasión sigue como si no lo hubiera, sin preguntar otra vez. El saludo y la vuelta abren su turno de siempre, y el silencio, que ya pedía juicio, no abre nada. Así, con `judge: local` y el modelo local apagado, un apunte pendiente no se come el saludo de cada día. Lo razona la nota de cierre de ME-3 del ADR 0037.
- **Lo que no cambia.** Los turnos propios siguen sin herramientas y bajo el tope mensual; el turno por un apunte lleva solo ese apunte, no la lista (ADR 0037 §4); y los encargos se dicen en cualquier nivel.

## Nota 2026-12-08 — el ámbito de cada turno y el modo de actividad (ME-4)

Enmienda que anuncia el [ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §12 y que cumple su §6.

- **§1, la cola.** Cada turno queda sellado con un ámbito, `private` o `public`, al aceptarlo: el que marque el modo de actividad del dueño en ese momento. Va en `turn:accepted` (`scope`) y la cola se lo pasa al código del turno, que con él recibe su vista de la memoria. No cambia aunque el modo cambie con el turno en marcha.
- **Poner un modo público corta lo privado.** La cola cancela los turnos privados en espera y el que esté en marcha, como `turn:cancel`, y el modo no se confirma hasta que han acabado. No hay plazo: se espera lo que tarde el turno en marcha en atender el corte.
- **Un turno público** lee y guarda solo en el almacén público, va sin apuntes y sin herramientas (hasta D-0), y su «hace cuánto del último mensaje» cuenta solo los mensajes públicos.
- **§6, regla 6.** Con el modo de juego o el de directo lo espontáneo calla: el saludo, la vuelta, el comentario tras un silencio y los apuntes que Shiro saca. No gasta intento ni juicio.
- **§6, los encargos.** Con un modo público puesto, un recordatorio que vence pasa a pendientes y se dice al quitar el modo, como en una llegada. Un turno de recordatorios cortado al poner el modo deja en pendientes todos sus avisos, también el que ya había dicho. El modo de juego, si no está marcado como público, no retiene los recordatorios.
- **Avisos del sistema.** Se guardan en el almacén del ámbito con el que se dijeron. Uno privado que esperaba en la cola cuando se pone un modo público se cancela y no se dice.

## Nota 2026-12-09 — opinar y proponer (IN-9)

Lo que el §8 dejó anunciado («los bloques siguientes añaden tipos») y la fila de IN-9 del §12. No cambia ninguna decisión: añade a la tabla del §3 tres disparos espontáneos, que aquí se llaman propuestas, y dice en qué nivel entran.

| Sentido         | Hecho                                                                  | Cómo llega                     | Disparo (`kind`) | `trust`    |
| --------------- | ---------------------------------------------------------------------- | ------------------------------ | ---------------- | ---------- |
| Reloj (`clock`) | La conversación lleva un rato parada desde que Shiro contestó al dueño | `turn:ended` y el temporizador | `opinion`        | `internal` |
| App (`app`)     | El dueño lleva mucho rato seguido delante                              | `presence:reported` (§4)       | `break`          | `internal` |
| App (`app`)     | Varios turnos del dueño han fallado en la última hora                  | `llm:failed`                   | `improve`        | `internal` |

- **Cuándo toca cada uno.**
  - `opinion`: a los 10 minutos de pausa (`opinion_after_minutes`) desde que acabó con respuesta un turno del dueño. Hay una oportunidad por pausa: se mira la primera vez que el dueño está delante con el plazo cumplido, y se pierde si para entonces ha pasado el doble.
  - `break`: a las dos horas seguidas delante (`break_after_minutes`). Una ausencia de cinco minutos (`break_rest_minutes`) reinicia la cuenta, y proponerlo, también.
  - `improve`: cuando en la última hora han fallado tres turnos del dueño (`improve_after_failures`). Un turno que falla en la nube y sale por el modelo local cuenta, y cuenta una vez.
- **Los tres pasos del §5.** Pasan por las mismas reglas del §6 que el saludo o el silencio. Solo `opinion` pasa por el juicio barato, con su propia pregunta: si Shiro tiene algo propio que decir sobre lo último que se habló. `break` e `improve` salen de un hecho medido y van directos al turno propio. En los tres, el turno puede callar. En una propuesta no se saca ningún apunte ([ADR 0037](0037-memoria-con-tipos-y-ambitos.md) §5): los apuntes siguen saliendo solo en el saludo, la vuelta y el silencio.
- **Qué cambia en el §6.** `opinion` se descarta si no puede decirse en su momento, como el resto de lo espontáneo. `break` e `improve` tampoco se guardan, pero su motivo sigue en pie: se vuelven a mirar en cada vuelta hasta que las reglas dejan paso o el motivo desaparece (el dueño se va cinco minutos; los fallos cumplen una hora). Las cuentas viven en memoria y se pierden al reiniciar el servidor. Si coinciden varios disparos sale uno por vuelta, por este orden: saludo, vuelta, mejora, descanso, opinión y silencio.
- **Qué cambia en el §8.** Los tres entran en `normal` y en `high`; en `low` y en `off`, no. `initiative.kinds` gana `opinion`, `break` e `improve`, y la configuración, las cuatro cifras de arriba. No suben la frecuencia: cuentan para el mismo intervalo entre intentos y para la misma cuenta de turnos sin respuesta.
- **Proponer una mejora es solo de palabra.** El turno propio sigue sin herramientas: no puede arrancar self-dev ni tocar nada, y su encargo se lo recuerda. Lo recoge la nota de esta fecha del [ADR 0023](0023-shiro-self-improvement-propose-only.md).
- **Lo que IN-9 no hace.** «Sugerir una tarea pendiente» ya lo cubre el disparo `topic` de ME-3. Comentar lo que el dueño está haciendo pide saber qué tiene delante: es del sentido de pantalla (SE-1, bloque 4).
- **Un cliente del bus puede adelantarlas.** `turn:ended` y `llm:failed` llegan por el bus, que no tiene token ([ADR 0027](0027-autenticacion-token-bus-stt-multicliente.md)): un cliente puede fingirlos para que toque opinar o proponer una mejora. No consigue más que eso: el disparo pasa por las reglas, el intervalo y el tope, y lo que se le encarga al modelo es un texto fijo que no sale del evento. Fila SEC-19 de la [revisión de seguridad](../security-review-2026-07.md).
- **Decisiones del agente, a revisar por el dueño.** Las cifras (10 minutos, 2 horas, 5 minutos, 3 fallos y la ventana de una hora, que es una constante y no una opción). Que solo opinar pase por el juicio. El orden cuando coinciden varios. Que la cuenta del rato delante y la de los fallos corran también con la iniciativa apagada: al encenderla puede salir una propuesta en el momento, igual que ya pasaba con el silencio. Y los textos que lee el modelo en cada propuesta (`own-turn-context.ts` y `judge.ts`).

## Nota 2026-12-10 — el sentido del equipo: «delante» y una razón más para callar (SE-1)

Lo anunciaba el §12 del [ADR 0038](0038-sentidos-fuentes-de-hechos.md). Con el sentido del equipo encendido cambian dos apartados de este ADR. Apagado, o sin datos, «delante» vale lo que valía. SE-1 lo trae en dos PR: este, con las reglas, y el del cableado, que las enciende.

- **§4, la presencia gana «activo en el equipo».** «Delante» es ahora: hay un cliente, su ventana está a la vista y el equipo no da al dueño por ausente. El equipo lo da por ausente cuando lleva sin tocar el teclado ni el ratón los minutos del ajuste `idle_after_minutes` (cinco de partida). Esa señal solo quita: con la ventana oculta, que el dueño toque el equipo no lo pone delante. La lee todo lo que ya miraba la presencia: las reglas de lo espontáneo, los disparos de vuelta y de descanso, y los recordatorios.
- **Dos excepciones, para no darlo por ausente cuando está.** Un mensaje suyo cuenta como actividad durante cinco minutos aunque no toque nada, porque puede estar hablando por voz. Y con un programa delante que marcó como llamada, vídeo o juego, no tocar el equipo no cuenta: son programas que se usan sin tocarlo.
- **§6, una razón nueva para callar: `call`.** Si el dueño tiene delante un programa que marcó como llamada, Shiro no empieza nada espontáneo. Los recordatorios se siguen diciendo, en voz alta y en mitad de la llamada: son un encargo suyo. La otra razón que anunciaba el ADR 0038, llevar un rato sin tocar el equipo, no es una regla aparte: entra por la presencia y sale como `away`.
- **Un recordatorio que suena sin tocar el equipo se repite a la vuelta.** Es la regla del §6 de siempre («sin nadie delante, se repite a la llegada») con el «delante» nuevo: si el aviso suena cuando el dueño lleva un rato sin tocar el equipo, Shiro lo dice y lo vuelve a decir cuando él vuelve a tocarlo. Antes, con la ventana a la vista, lo daba por oído aunque no hubiera nadie.
- **El saludo de vuelta y el descanso leen ese mismo «delante».** Quien deja la ventana a la vista y se va ya no cuenta como delante: Shiro calla mientras tanto y, cuando él vuelve a tocar el equipo, le toca el disparo de vuelta, que antes no se daba porque la ventana nunca dejó de verse. No sube ningún tope: es un disparo espontáneo más, con el regulador, el intervalo entre intentos, el no insistir y el tope de gasto, que es lo que pide el ADR 0038 §5. Para el descanso, un rato largo sin tocar el equipo cuenta como haber descansado.
- **Lo que no se arregla.** No tocar el equipo no es lo mismo que haberse ido. Quien ve media hora de vídeo sin mover el ratón, en un programa que no marcó como vídeo, cuenta como ausente y al tocarlo puede recibir el saludo de vuelta. Se evita marcando el programa o alargando `idle_after_minutes`. Y si el sentido se queda sin datos mientras daba al dueño por ausente, «delante» vuelve a ser lo que diga la ventana (ADR 0038 §6): puede salir un saludo de vuelta sin nadie. Uno, y con el regulador.
- **Un cliente del bus no gana nada nuevo.** `turn:accepted` llega por el bus, que no tiene token: uno falso solo hace que el equipo no dé al dueño por ausente durante cinco minutos, que es lo que pasaba sin este sentido. La señal del equipo no viaja por el bus y un cliente no puede falsearla. Cuenta cualquier turno de origen `user`, sin mirar su ámbito, porque hoy todos son del dueño: si D-0 trae mensajes de otras personas con ese origen, habrá que mirarlo.
- **Decisiones del agente, a revisar por el dueño.** Que el equipo solo quite el «delante» y nunca lo ponga. Los cinco minutos del mensaje reciente, que son una constante. Las tres clases de programa que no cuentan como ausencia. Que los recordatorios lean el «delante» nuevo, con la repetición que eso trae. Y que el saludo de vuelta y el descanso lo lean también, en vez de mirar solo la ventana. La otra opción, que propuso la segunda revisión del PR, es que el equipo solo sirva para callar: nunca daría un saludo de más, pero tampoco saludaría a quien vuelve habiendo dejado la ventana a la vista. Se eligió esta porque el ADR 0038 §5 dice que el equipo completa el «delante», que sigue siendo uno solo. Cambiarlo es dar a los disparos la señal de la ventana por separado.

## Nota 2026-12-10 — el servidor pregunta a los sentidos y el arranque los monta (SE-1)

Lo anunciaba el §12 del [ADR 0038](0038-sentidos-fuentes-de-hechos.md). Es la segunda nota de SE-1 en este ADR. La anterior cuenta qué cambia en la presencia y en las reglas de callar; esta, lo que quedaba del §3 y lo que trae el PR del cableado.

- **§3, a un sentido de fuera el servidor le pregunta.** Este ADR decía que añadir un sentido era añadir «una fuente que emite sus eventos tipados». Vale para los de dentro de la app, como la presencia y el reloj. Los de fuera no emiten nada: el servidor les pregunta con una cadencia y guarda solo la última lectura (ADR 0038 §2 y §6). El bus no sabe quién emite, así que un hecho que llegara por él se podría suplantar. La confianza sale del tipo del dato: listas cerradas, números y sí o no, y ningún texto de fuera hasta IN-7.
- **La tabla de disparos no gana filas con SE-1.** El ADR 0038 §12 las anunciaba. El sentido del equipo no abre ningún turno: cambia cuándo se dan los disparos que ya había, por la presencia y por la razón `call`, y qué sabe el modelo cuando contesta. De los cuatro usos del ADR 0038 §5 quedan encendidos tres: callar, la presencia y el contexto. El cuarto, motivar un disparo, no tiene todavía ningún disparo que lo use. Es una decisión del agente, a revisar por el dueño: un disparo propio del equipo («llevas tres horas con el mismo programa») sería una ocasión nueva, con su fila y su encargo, y nadie la ha pedido.
- **El arranque monta los sentidos, y vienen apagados.** `senses.computer.enabled` está en `false` en el archivo del repositorio. Encendido, el servidor crea el sentido, le pregunta cada cinco segundos y cuenta su estado a la app con `sense:changed` (ADR 0038 §10): al cambiar, al conectarse un cliente y al poner o quitar un modo público. Al ponerlo se anuncia lo primero, sin esperar a que acaben los turnos privados en marcha: desde ese momento la app no tiene datos que enseñar. Un bloque `senses:` que no vale detiene el arranque antes de abrir el puerto, como `initiative`. Si el sentido no arranca (fuera de Windows, o sin su librería, como hoy en el binario instalado), queda en `failing` y todo sigue como si no existiera.
- **Lo que cuesta, medido** (ADR 0038 §7). Con el sentido encendido y la cadencia de partida, un minuto con doce lecturas gasta 30 ms de procesador más que el mismo proceso sin sentidos: el 0,05 % de un núcleo, contando los 25 ms de enlazar la librería, que se pagan una vez. La memoria sube 2 MB. Medido en el portátil de desarrollo, con el objeto que pregunta, el sentido y el lector de Windows de verdad, sin el resto del servidor. Queda muy por debajo del tope del ADR (50 MB o el 1 % de un núcleo).
- **La tabla de programas de partida** está en `config/modules.config.yaml`: unos pocos programas corrientes de Windows, con su clase. Es una decisión del agente, a revisar por el dueño. La que más se nota es Discord como llamada: está delante tanto para escribir como para hablar, y se eligió que Shiro calle de más antes que hablar en mitad de una llamada.

## Nota 2026-12-10 — avisos por importancia: la notificación del sistema (SE-2)

Cumple lo que el §6 y el §13 dejaban para SE-2: avisar por otra vía según la importancia. El plan no le pedía un ADR propio y este paso no lo estrena: enmienda el §6 (cómo se dice un encargo) y el §11 (un evento más). SE-2 lo trae en dos PR: este, con lo que decide el servidor, y el de la app, que enseña la notificación.

- **§6, «cómo, cuando se dice» gana una cuarta cosa.** Si no hay nadie delante, el encargo se dice igual, se queda en pendientes y además **sale por las vías de fuera del chat que su importancia alcance**. Una vía es un sitio donde el dueño puede enterarse sin mirar la app. La primera es `desktop`, la notificación del sistema. El móvil, la superposición y la cámara son de SE-6.
- **Los niveles son los tres que ya tenía un recordatorio:** `low`, `normal` y `high`. Cada vía tiene un mínimo, y el de la notificación es `normal`. De partida, uno `low` no sale de la app, y los `normal` (lo que es un recordatorio si no se pide otra cosa) y los `high` salen además como notificación.
- **Cuándo sale.** Cuando el texto del turno de avisos sale sin nadie delante: el mismo momento y el mismo «delante» que deciden si se repite a la llegada. Con el dueño delante no hace falta, y por eso la repetición a la llegada no lo pide otra vez. Si para cuando sale esa repetición se ha vuelto a ir, sí.
- **Un turno, un aviso.** Si el turno dice varios recordatorios, sale un solo aviso, con el texto del turno y la importancia del más importante.
- **El servidor decide y la app enseña.** El servidor lo pide a los clientes con un evento nuevo, `notice:raised` (core → clientes), uno por vía, con un id, la importancia, la vía, el texto y el turno que lo dijo. Lo enseña cada cliente que sepa usar esa vía, si el dueño la activó en él. El servidor no sabe si alguno lo hizo, y no escucha el evento.
- **Qué texto lleva.** Lo que Shiro dijo en el chat, en una línea y recortado a 300 caracteres. Con `show_text: false` dice solo «Tienes un recordatorio.», o cuántos.
- **Con un modo público puesto no sale ninguno.** Los recordatorios ya esperaban a que el dueño lo quitara (§6); quien decide las vías lo comprueba además por su cuenta, porque la pantalla puede estar saliendo en un directo.
- **No pasa por el regulador ni gasta.** Es parte de un encargo, y pedir la notificación no llama a ningún modelo.
- **El bloque `notices:`** de la configuración tiene un sub-bloque por vía. El de `desktop` lleva `enabled` (`true`), `min_importance` (`normal`) y `show_text` (`true`). Es estricto, como `initiative:`: con una clave mal escrita el servidor no arranca.
- **Alternativas consideradas.** _Que la notificación la lance el servidor_, con un proceso auxiliar o una librería nativa: llegaría también con la app cerrada, pero saldría a nombre de otro programa o pediría una dependencia nueva, y el plan apuntaba al permiso de notificaciones que la app ya tiene. _Que la app lo deduzca sola_ de `llm:responded` cuando su ventana no se ve: no estrena evento, pero la importancia y el «delante», que incluye el sentido del equipo, solo los conoce el servidor. _Un evento con la lista de vías:_ no deja que cada vía lleve su texto. _Avisar también de lo espontáneo:_ un saludo o un apunte piden al dueño delante (§6) y no se guardan; no se avisa de ellos.
- **Lo que no hace.** Sin ningún cliente conectado no hay quien enseñe la notificación: el recordatorio espera en pendientes, como hasta ahora. Solo avisa de recordatorios. No hay más vías.
- **Cómo lo enseña la app.** Con la API web `Notification`, que vale en el navegador y en el binario, sin dependencias nuevas. Cada copia lo activa por su cuenta en Setup → Avisos y viene apagado: el permiso solo se puede pedir con un gesto del dueño. Antes de enseñar un aviso comprueba el evento entero, porque el bus no tiene token, y con un modo público puesto no enseña ninguno aunque le llegue. Los `high` piden quedarse en pantalla hasta que se cierran. El clic en la notificación enfoca la ventana. **En el binario instalado**, donde la notificación la pone el plugin de Tauri, lo de quedarse en pantalla no se aplica y el clic puede no traer la ventana al frente. Sin probar con una notificación de Windows de verdad.
- **Decisiones del agente, a revisar por el dueño.** No escribir un ADR propio (si lo prefiere aparte, esta nota es su borrador). Que la notificación la enseñe la app y no el servidor. El mínimo `normal`. Que lleve el texto de partida: en un directo sin el modo público puesto, una notificación puede verse en pantalla con lo que el dueño pidió que se le recordara. Un aviso por turno, con la importancia más alta. Los 300 caracteres. Y, de la app: que venga apagado en cada copia y que los `high` se queden en pantalla.

## Nota 2026-12-10 — una llamada de Discord, esté delante o no (SE-3)

Con el sentido de Discord del [ADR 0038](0038-sentidos-fuentes-de-hechos.md) encendido, las dos reglas de la nota del sentido del equipo que hablan de una llamada valen también cuando Discord no está delante. Apagado, o sin datos, nada cambia.

- **§6, la razón `call`.** Shiro no empieza nada espontáneo si el dueño tiene delante un programa que marcó como llamada, **o si el sentido de Discord dice que está en una**. Los recordatorios se siguen diciendo, en voz alta y en mitad de la llamada.
- **§4, «activo en el equipo».** En una llamada de Discord, no tocar el equipo no cuenta como haberse ido, igual que con una llamada delante. Solo quita la ausencia que pone el equipo: con la ventana de la app oculta, estar en una llamada no pone al dueño delante.
- **La música no toca ninguna de las dos.** Que suene no dice que el dueño esté delante ni pide silencio.
- **Un cliente del bus no gana nada nuevo.** Esta señal tampoco viaja por el bus.
- **Decisión del agente, a revisar por el dueño.** La otra opción era que el sentido de Discord solo diera contexto al modelo. Se eligió esta porque saber «si está en una llamada» sirve sobre todo para no hablarle encima, y porque arregla lo que dejaba la tabla de partida del equipo: Discord delante cuenta como llamada aunque solo se esté escribiendo. Con este sentido encendido, Discord se puede marcar como `other` en esa tabla.
