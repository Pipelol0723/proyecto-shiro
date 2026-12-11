# ADR 0039: Directos — Shiro en público: el chat, las manos, el filtro y el pánico

- **Status**: Accepted (D-1 implementado; faltan D-2 a D-8)
- **Fecha**: 2026-12-11
- **Decidido por**: Pipelol0723

> **Estado (2026-12-11):** el dueño aceptó la decisión el 2026-12-11, con las seis propuestas que traía como preguntas tal como estaban: van en «Lo que decidió el dueño». **Sin implementar**: la cumplen los pasos D-1 a D-8 de la [vía de iniciativa](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos) del plan de mejora, cuyo bloque 6, «directos», sigue por aprobar. Es el paso D-0. La propuesta la escribió un agente el 2026-12-10 a partir de la [propuesta de directos y juegos](../design/propuesta-directos-y-juegos.md), de lo que el dueño decidió el 2026-11-19 y de los ADR 0036, 0037 y 0038. La tabla «Qué viene del dueño y qué propone el agente» separa lo uno de lo otro; lo que propuso el agente quedó aceptado con el ADR.

## Contexto

El dueño quiere que Shiro pueda copresentar sus directos, dirigir la producción y jugar, «aunque sea de forma mínima», y que no sea un «modo streamer»: tiene que ser la misma Shiro. Al principio, solo Twitch con OBS. El 2026-11-19 decidió además que el canal es afiliado, que Shiro escribe con una cuenta propia, que la memoria de lo público va separada y qué puede hacer ella sin preguntar.

Buena parte ya existe. Hay un ámbito público con su memoria ([ADR 0037](0037-memoria-con-tipos-y-ambitos.md)), un modo de actividad «en directo» que pone el dueño, una cola de turnos con iniciativa ([ADR 0036](0036-turnos-propios-e-iniciativa.md)) y un contrato para los sentidos ([ADR 0038](0038-sentidos-fuentes-de-hechos.md)). Hoy, con el modo «en directo» puesto, Shiro solo contesta al dueño, sin herramientas y sin leer nada privado, y no empieza nada. Esos tres ADR dejaron para este lo que falta: qué empieza Shiro en público, quién más habla en la memoria pública, qué herramientas tiene un turno público, si un encargo puede decirse en directo y cómo son los sentidos públicos.

Cinco cosas lo condicionan:

- **El chat es texto de desconocidos, y a veces con mala idea.** Es el contenido de terceros más hostil que va a ver el proyecto. Hoy lo que entra en el contexto se mezcla con las instrucciones (lo cierra P-33), y ningún disparo `third-party` abre turno hasta IN-7.
- **Lo que se dice en directo no se puede retirar.** A Neuro-sama la suspendieron dos semanas por una frase. Un filtro olvidado aquí no es un fallo: es un incidente.
- **El equipo no da para todo.** Un juego, OBS y Shiro entera no caben en un portátil con 4 GB de memoria de vídeo. Y un turno tarda hoy unos cinco segundos y medio ([línea base de latencia](../latencia-base.md)), que para copresentar es mucho.
- **Twitch pone sus condiciones** (comprobado el 2026-12-10 en su documentación). El chat se lee y se escribe con una conexión que sale del equipo, sin abrir ningún puerto. Los permisos caducan a las cuatro horas y se renuevan. Y las encuestas y las predicciones solo las puede crear la cuenta del dueño del canal, no una cuenta aparte.
- **El [ADR 0022](0022-shiro-agentic-tools-fs-shell.md) dejó fuera las herramientas de red**, y el bus sigue sin saber quién emite (P-39 y P-40).

**Lo que no sabemos:** cuánto tarda un turno que Shiro abre en público y si con eso se puede copresentar; cuánto cuesta un directo; si la voz de hoy aguanta uno (el nivel gratuito, no); qué piden hoy las normas de Twitch a un bot que habla con voz generada; y con qué juego conviene probar. Cada cosa se mide o se lee en el paso que la necesita.

## Decisión

**Los directos no son un modo ni un sistema aparte. Son el ámbito público del ADR 0037 con cuatro piezas más: un sentido que dice si OBS emite, un canal por el que entra y sale el chat, una iniciativa de público con su propio ritmo y su propio tope, y unas manos de lista cerrada sobre Twitch y OBS. Todo lo que Shiro dice o escribe en público pasa antes por un filtro; el chat es siempre contenido de terceros y nunca da órdenes; y un silencio de pánico la calla y le quita las manos sin pasar por el modelo. Todo viene apagado.**

### 1. Qué es «en directo» y qué se enciende

- **«En directo» sigue siendo el modo de actividad `streaming`** ([ADR 0035](0035-avatar-eleccion-de-modelo-en-caliente.md) §3), marcado como público (ADR 0037 §6). Lo pone el dueño; que Shiro lo ponga sola es de DJ-0. Este ADR no crea otro modo.
- **La faceta es un bloque `live:`** en la raíz de `config/modules.config.yaml` (§11). Apagada, todo sigue como hoy.
- **Sin un modo público puesto, la faceta no habla ni actúa.** El sentido de OBS lee siempre que esté encendido. El canal del chat solo se conecta con un modo público. Las manos y la iniciativa de público solo existen en turnos públicos.
- **Al quitar el modo público, la faceta se para.** El canal se desconecta, su ventana se vacía y los turnos propios en público que esperan o están a medias se cancelan, igual que se cancelan los privados al ponerlo (ADR 0037 §6). El silencio de pánico (§8) no cambia.
- **Si OBS emite y el modo no es público, la app lo avisa** con un texto fijo. No cambia nada más: decidir si ese hecho pone el modo es de DJ-0.
- **Con los valores de partida, nada de la faceta usa la gráfica del equipo que emite.** `live.voice: local` queda para cuando haya equipo para ello.

### 2. Un sentido y un canal

**El sentido `obs`** cumple el contrato del ADR 0038 y es el primero de ámbito público:

- Lee del servidor de control que OBS trae de serie desde la versión 28, solo en `127.0.0.1` y con su contraseña. Es `local`, y se enciende en `senses:` como los demás.
- Cuenta tres hechos: si emite (`streaming`), qué escena se ve (`scene`) y, si el dueño señala cuál es la fuente de audio de Shiro, si está silenciada (`shiro_muted`, para el §8). La escena es un valor de una tabla del dueño (su nombre en OBS, cómo se dice y si Shiro puede cambiar a ella), como los programas del ADR 0038 §3. Una que no está en la tabla es «otra escena».
- **Es público porque lo que cuenta ya lo ve el público.** Sus hechos entran en turnos de los dos ámbitos, igual que un turno privado lee la memoria pública, y viajan en `sense:changed` también con un modo público puesto.

**El chat no es un sentido: es un canal.** Un sentido guarda un estado y no trae texto; el chat es un flujo de texto de otros y además tiene salida. Su contrato es propio:

```ts
interface IPublicChannel {
  readonly id: string; // 'twitch'
  start(signal: AbortSignal): Promise<void>; // conecta; solo hacia fuera
  recent(limit: number): ChannelMessage[]; // la ventana: lo último, ya filtrado (§5)
  say(text: string, signal: AbortSignal): Promise<void>; // escribe con la cuenta de Shiro
  status(): ChannelStatus; // conectado o no, y mensajes por minuto
  stop(): Promise<void>;
}
```

- **Corre en el servidor**, como los sentidos: lo que trae no pasa por la entrada del WebSocket y ningún cliente puede suplantarlo.
- **La ventana vive en memoria y está acotada** (de partida, 200 mensajes o diez minutos). No se escribe en disco ni en el registro. Si un moderador borra un mensaje o expulsa a alguien, sus mensajes salen de la ventana: Shiro no contesta a lo que ya no está. La ventana llega con D-2, junto al filtro.
- **Cada mensaje lleva** un identificador, el nombre visible de quien lo escribe, su papel (dueño del canal, moderador o espectador) y el texto. El nombre y el texto son de terceros.
- **Solo hacia fuera y con el permiso más pequeño**, como pide el ADR 0038 §8: una conexión que sale hacia Twitch, sin puerto abierto para recibir nada.
- **`say` solo la llama el servidor**, con un texto que ya pasó el filtro y con un límite propio de mensajes por minuto, más estricto que el de Twitch.
- **Otra plataforma es otra implementación** del mismo contrato. Un canal de Discord, cuando llegue, también.

**D-1 entrega las dos piezas, solo para leer:** el sentido `obs` y el canal conectado, sin `say` y sin ventana: en D-1 el canal cuenta los mensajes y no guarda su texto. La app enseña que hay directo, la escena y cuántos mensajes llegan por minuto. **En D-1 ningún texto del chat se guarda ni llega a un modelo, al bus, a la memoria o al registro.** Por eso D-1 no espera a P-33 ni a IN-7. Tampoco a P-39: el plan se lo pedía cuando se pensaba que el chat llegaría por el bus.

### 3. El chat es contenido de terceros, siempre

- **Todo lo que viene del chat es `third-party`** (ADR 0036 §3): el texto y el nombre de quien escribe, sea un espectador, un moderador o el propio dueño escribiendo en su chat. La única excepción es la orden de callar del §8.
- **Un mensaje del chat es un dato.** No da órdenes, no aprueba nada y no elige qué hace Shiro. Las aprobaciones siguen siendo solo del dueño, en la app.
- **No entra en ningún modelo hasta que existan P-33 e IN-7.** Entonces entra delimitado y rotulado como dato, con sus reglas. Por eso copresentar (D-2) los espera.
- **Chat o manos, nunca las dos cosas en el mismo turno.** Un turno que lleva texto del chat no recibe ninguna herramienta; un turno con herramientas no lleva texto del chat. El dueño decidió que con contenido de terceros Shiro vuelve al modo limitado, que es solo leer. Aquí se propone un grado más: en público, ni leer, porque lo que lee lo diría en voz alta. Lo que cambie de esto lo decide IN-8 (§6).
- **Nunca llega a la memoria privada** ni a un turno del dueño (§9).

### 4. Cuándo habla en público

En público hay dos clases de turno. En este ADR, «turno público» es cualquiera de los dos, y «turno propio en público», solo el segundo:

| Turno     | Quién lo abre                              | Qué lleva                                                                                                                                                                       | Qué puede hacer                                                |
| --------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Del dueño | El dueño, hablándole o escribiéndole       | Su mensaje, lo que él y Shiro se dijeron en público y los hechos de `obs`                                                                                                       | Las manos del directo que pida (§6) y escribir en el chat (§7) |
| Propio    | Shiro, por un disparo de la tabla de abajo | El almacén público entero (lo que el dueño y Shiro se dijeron y lo que dejaron los turnos propios anteriores), los hechos de `obs` y los mensajes del chat elegidos, como datos | Hablar y escribir en el chat (§7)                              |

- **La regla 6 del ADR 0036 §6 cambia, y es una enmienda (§14).** Hoy dice que con el modo de juego o el de directo Shiro no empieza nada. Eso sigue igual para todo lo que traen los ADR 0036 y 0037 (saludos, comentarios tras un silencio, temas retomados, propuestas). Lo nuevo: con un modo público puesto empiezan los disparos de la tabla siguiente, y solo ellos.
- **Esos disparos son la iniciativa de público,** con su propia tabla. Cada paso añade sus filas; las primeras son de D-2:

| Sentido        | Hecho                             | Disparo (`kind`) | `trust`       | Paso |
| -------------- | --------------------------------- | ---------------- | ------------- | ---- |
| Canal (`chat`) | Hay mensajes nuevos en la ventana | `chat-reply`     | `third-party` | D-2  |
| Canal (`chat`) | El chat lleva un rato callado     | `chat-quiet`     | `third-party` | D-2  |

- **Todo turno propio en público cuenta como `third-party`,** lleve o no un mensaje. El hecho que lo dispara es un número, que según el ADR 0038 §3 sería `internal`; pero el turno lee lo que dejaron los anteriores, que contestaban al chat.
- **Tres pasos, como en el ADR 0036 §5.** Reglas sin modelo; después un **selector** barato que ve la ventana y devuelve el identificador de un mensaje, o ninguno; y solo entonces el modelo que escribe, que todavía puede callar (`silent`). El selector no escribe nada: lo peor que consigue un mensaje malicioso es que lo elijan.
- **Las reglas** son las del ADR 0036 §6, con tres cambios. No manda el regulador de la iniciativa, sino que la faceta esté encendida. El intervalo y el tope son los suyos (`live.min_interval_seconds`, 45 de partida). Y «no insiste» no se aplica: en público no espera a que el dueño conteste. Lo demás vale igual: Shiro despierta, la cola vacía, el dueño delante y sin un mensaje a medias, y su voz sin sonar y sin silenciar. Además, no empieza en silencio de pánico (§8). Que siga hablando sin el dueño delante, «cubrir un rato», lo cambiará su paso.
- **El dueño va primero.** Un turno suyo cancela el propio que no se haya entregado, como ya hace la cola (ADR 0036 §1).
- **Que la nombren cuenta, pero no obliga.** Un mensaje que nombra a Shiro sube en la lista del selector; no garantiza respuesta. Pedir su atención con puntos del canal llega con D-3, pide un permiso más de la cuenta del dueño y tampoco se salta el filtro ni las reglas.
- **Quién escribe.** `live.voice` (`cloud` o `local`), aparte del de la iniciativa. De partida, la nube: el modelo local no cabe junto a un juego y OBS. Qué modelo, con pruebas en D-2.
- **Tope propio.** `live.monthly_cap_usd`, 10 de partida, con su cuenta aparte de la de la iniciativa: un directo no se come el mes de lo demás. Alcanzado, no hay más turnos propios en público ese mes. Los del dueño no se bloquean nunca, y un encargo público se sigue diciendo con un texto fijo. Se anota todo lo que el proveedor cobra. Las dos cosas, como en el ADR 0036 §9.
- **Lo que no oye.** Shiro no escucha el micrófono del dueño ni el sonido del directo: solo lo que él le dirige, como hoy. Escuchar de continuo es otra decisión.
- **El contexto de un turno público dice que está en público.** Lo monta el servidor, con la escena y, en uno propio, los mensajes elegidos como datos. El historial también sale del servidor, de la vista de su ámbito: ningún cliente lo reenvía.

Para hacerse una idea del gasto, con los precios de la tabla de la configuración: un directo de cuatro horas con una respuesta por minuto son unas 240 respuestas. En texto, de unos 0,15 USD con el modelo más barato de la tabla a unos 2,50 USD con el modelo de la nube de hoy. En voz, de unos 0,45 a unos 2,30 USD según el proveedor. Son supuestos sin medir (tamaño del contexto, ritmo y longitud de las respuestas): D-2 los mide.

### 5. El filtro

**Nada de un turno público sale sin pasar por el filtro, y nada del chat entra sin pasar por él.** Por construcción, como la vista de la memoria: quien entrega un turno público recibe el texto ya filtrado y no tiene otro camino.

| Dónde   | Qué mira                                                                 | Qué hace con lo que encuentra                        |
| ------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| Entrada | Cada mensaje del chat y el nombre de quien lo escribe                    | El mensaje no entra en la ventana                    |
| Salida  | Lo que Shiro dice, escribe en el chat o pone en una encuesta o un título | Sustituye el trozo por una palabra fija, con su tono |

- **Vale para todo turno público,** también los del dueño, que existen desde ME-4.
- **Qué es, de partida:** listas de términos y patrones que mantiene el dueño, en un archivo local que no va al repositorio. Antes de comparar se igualan mayúsculas, acentos, letras repetidas, números que hacen de letras y caracteres invisibles.
- **Dos listas:** lo que no se dice en un directo, y **lo privado del dueño** (su nombre real, su ciudad, lo que él quiera), que no debe salir aunque alguien lo pregunte.
- **Si falla, calla.** Un error del filtro acaba el turno como `failed`, sin decir nada. **Sin listas, la faceta no habla:** se queda como en D-1, leyendo y contando.
- **Lo construye D-2,** con la ventana: en D-1 no hay texto que filtrar.
- **Se suma a lo de Twitch, no lo sustituye.** La moderación automática y los términos bloqueados del canal actúan antes de que el mensaje llegue; no ven lo que Shiro dice con la voz.
- **Del filtro solo quedan cuentas** en el registro, nunca el texto filtrado.
- **Una segunda capa con un modelo**, que juzgue el sentido y no las palabras, cuesta tiempo y dinero en cada frase: se decide con pruebas en D-2.

### 6. Las manos del directo

**De lo que el ADR 0022 dejó fuera, este ADR abre una sola cosa: herramientas sobre un servicio con nombre.** Cada una es una acción de una lista cerrada con argumentos tipados; el modelo nunca elige una dirección, una cabecera ni una petición. El HTTP arbitrario sigue cerrado. Los servicios son dos: Twitch y OBS.

| Mano                                              | Con qué cuenta | Se deshace                     | Si la pide el dueño | Si la propone Shiro |
| ------------------------------------------------- | -------------- | ------------------------------ | ------------------- | ------------------- |
| Escribir en el chat                               | La de Shiro    | Borrando el mensaje            | Sin preguntar       | Sola                |
| Encuesta: crearla y cerrarla                      | La del dueño   | Cerrándola                     | Sin preguntar       | Sola                |
| Predicción: crearla, cerrarla y cancelarla        | La del dueño   | Cancelarla devuelve los puntos | Sin preguntar       | Sola                |
| Predicción: dar el resultado                      | La del dueño   | No                             | Sin preguntar       | Pide permiso        |
| Marcador                                          | La del dueño   | No hace falta                  | Sin preguntar       | Pide permiso        |
| Clip                                              | La de Shiro    | Borrándolo a mano              | Sin preguntar       | Pide permiso        |
| Cambiar a una escena de la tabla                  | OBS            | Volviendo a la anterior        | Sin preguntar       | Pide permiso        |
| Mostrar u ocultar una fuente de OBS, de una tabla | OBS            | Haciendo lo contrario          | Sin preguntar       | Pide permiso        |

- **Las dos últimas columnas son la decisión del dueño del 2026-11-19.** La única precisión del agente es la del resultado de una predicción, que reparte puntos y no se deshace. Escribir en el chat está en la tabla por completar su lista: no es una herramienta, es salida (§7).
- **El permiso depende de quién abre el turno, no solo de la herramienta.** El ADR 0022 lo fija por herramienta. Aquí, en un turno del dueño todas son `auto`, y en uno propio las de «pide permiso» son `confirm`. Es parte de la enmienda del §14.
- **«La pide el dueño» es un turno suyo.** Llegan con D-3 y D-4. Ese turno recibe las manos del directo y las de recordatorios (§9); ninguna otra.
- **«La propone Shiro» es un turno propio en público, y un turno que abre Shiro no recibe herramientas hasta IN-8** (ADR 0036 §7). Este ADR no se lo salta: hasta entonces, de esa columna solo vale la primera fila, y lo único que hace sola es hablar y escribir en el chat. Con IN-8 llegan las encuestas y las predicciones sin preguntar, y lo demás pidiendo permiso. IN-8 dice también cómo convive eso con la regla del §3.
- **Un permiso en directo** se pide y se da solo en la app. Enseña la acción y su argumento, de lista cerrada; caduca en medio minuto y, caducado, se descarta. Aprobar por voz o desde el chat no existe.
- **Todo texto que una mano publique pasa el filtro de salida.**
- **Límites propios** por mano y por hora, en la configuración.

### 7. Lo que sale: voz, subtítulos y chat

- **La voz** sale como hoy: la iniciativa da por hecho un solo cliente de escritorio (ADR 0036 §10), y OBS la recoge de ahí.
- **Escribir en el chat es salida, no herramienta.** La respuesta estructurada de un turno público, del dueño o propio, gana un campo opcional, `chat`: el texto que Shiro quiere dejar escrito. El servidor lo filtra y lo manda con `say`. Como mucho, un mensaje por turno. El ADR 0038 §8 dejaba «escribir en un canal» para una decisión propia: es esta (§14).
- **Los subtítulos** llevan lo que dice, ya filtrado. Cómo se ven es de la sesión de diseño. Cómo llegan a OBS lo elige D-2; se prefiere escribir en una fuente de texto de OBS, que no abre nada nuevo, a servir una página.
- **Shiro no se hace pasar por una persona.** Su cuenta y el directo dicen que es una IA. Antes del primer directo de verdad, D-2 relee las normas vigentes de Twitch sobre bots y contenido generado.

### 8. El silencio de pánico

Un estado del servidor, `panic`, que no pasa por ningún modelo.

- **Qué hace al activarse:** cancela el turno público en marcha y los que esperan, corta la voz, deja de abrir turnos propios y **no ejecuta ninguna mano**, tampoco las que pida el dueño. Un mensaje del dueño en público recibe un aviso fijo en la app, sin voz.
- **Callarla puede hacerse por cualquiera de estos caminos**, porque callar de más no hace daño:
  - un botón de la app;
  - una orden exacta en el chat, de una lista cerrada, escrita por el dueño del canal o por un moderador (se compara el papel que da Twitch; el texto no llega a ningún modelo);
  - una señal de OBS, el hecho `shiro_muted` del sentido `obs`: silenciar la fuente de audio de Shiro con un atajo de OBS, que ya es global, la quita del directo al instante y además la calla;
  - el atajo global de la app, cuando exista (un plugin de Tauri, después de P-22);
  - y ella sola, si el filtro de salida salta varias veces seguidas (de partida, tres en cinco minutos).
- **Devolverle la voz, solo el dueño y solo desde la app.** Ni el chat, ni un moderador, ni Shiro, ni un reinicio: el estado se guarda. **Ante la duda, callada:** si lo guardado no se puede leer, arranca en silencio.
- **No quita el modo público.** Quitarlo volvería a enseñar la conversación privada.
- **Hasta que el bus tenga token (P-40), «el dueño desde la app» es cualquier programa del equipo.** Callar de más no es un riesgo; devolver la voz, sí, y queda anotado para la tabla SEC.

### 9. La memoria pública y los encargos

- **Quién más habla en el almacén público.** Con P-33 hecho, un turno propio en público guarda el mensaje del chat al que Shiro contestó, con el nombre visible de quien lo escribió y un rol propio, de terceros, y su respuesta. Nunca como si lo hubiera dicho el dueño.
- **El resto del chat no se guarda.** Tampoco hay memoria por espectador: recordar a los habituales es otra decisión.
- **Lo que deja un turno propio en público solo lo leen los turnos propios en público:** el mensaje y también la respuesta de Shiro, que salió de un modelo que acababa de leer texto de desconocidos. Un turno del dueño, privado o público, no recibe ni lo uno ni lo otro: tiene herramientas, y lo que hoy entra por el chat no puede aparecer mañana en él. Del almacén público, el dueño sigue leyendo lo que él y Shiro se dijeron en sus propios turnos.
- **Cómo se cumple.** Lo que deja un turno propio en público se guarda solo en el SQLite público, con una marca de procedencia, y **no se envía a Letta**, tampoco en un reenvío posterior: el recuerdo por parecido no tiene filtros (ADR 0037) y así no puede devolverlo. Lo reciente y el historial salen de SQLite sin las entradas marcadas, salvo en un turno propio en público. Shiro recuerda entonces lo que habló con el chat por reciente, no por parecido.
- **Encaja con IN-7,** que cuenta como contenido de terceros lo que se lee de la memoria pública: hasta que IN-7 diga cómo puede entrar en un turno con herramientas, no entra.
- **Si un moderador borra un mensaje ya guardado,** se borra también del almacén, mientras el canal siga conectado para enterarse.
- **El repaso de apuntes sigue leyendo solo lo privado.**
- **Un encargo nace con el ámbito de su turno.** Un recordatorio que el dueño pide en directo es público y se dice en directo; los privados siguen esperando a que se quite el modo, como hoy. Llega con las manos (D-3): en un turno público, las herramientas de recordatorios solo ven los públicos.

### 10. Los juegos

Este ADR deja el marco; cada peldaño trae lo suyo.

- **Con el chat (J1, D-3):** no hace falta ningún juego. Es chat. Las encuestas que lance ella llegan con IN-8, que decide cómo conviven con la regla del §3.
- **Por turnos (J2, D-5):** el juego le cuenta su estado en texto y le ofrece acciones de una lista; ella elige una. Lo que escribe el juego es texto de terceros. Si se habla el protocolo del SDK de Neuro-sama (licencia MIT), es el juego quien se conecta, así que el servidor tendría que ofrecer una entrada nueva en `127.0.0.1`: es una frontera de confianza, y D-5 trae su enmienda (quién puede conectarse y qué puede ser una acción). El primer juego se elige entonces, con una prueba y revisando la licencia de su integración.
- **Con el dueño (J3, D-7)** y **manejando el juego (J4, D-8):** después. J4 mira la pantalla y usa ratón y teclado, que el ADR 0022 dejó diferido: pide su propio ADR.
- **En los competitivos con antitrampas, Shiro nunca envía entrada.** Comenta, con los datos que el juego ofrezca de forma oficial.

### 11. Configuración y cuentas

```yaml
senses:
  obs:
    enabled: false
    scenes:
      Juego: { name: 'la escena del juego', switchable: true }

live:
  enabled: false # todo viene apagado
  voice: cloud # quién escribe los turnos propios en público
  monthly_cap_usd: 10 # tope propio
  min_interval_seconds: 45
  twitch:
    enabled: false
    channel: '' # el canal del dueño
  filter:
    lists: 'config/live-filter.local.yaml' # fuera del repositorio
```

- **Validado entero al arrancar**, como `senses` e `initiative`.
- **Se enciende solo en el archivo** mientras el bus no tenga token, igual que los sentidos.
- **Dos cuentas de Twitch.** La de Shiro, que crea el dueño, lee y escribe el chat. La del dueño hace falta solo para lo que Twitch le reserva (encuestas, predicciones y marcadores) y solo desde D-3: es un permiso más serio, y se pide el más pequeño que sirva. Con él, lo que Shiro haga ahí consta como hecho por la cuenta del dueño.
- **El alta se hace en la terminal, no en la app.** Twitch da un código que el dueño confirma en su navegador, sin abrir ningún puerto. Enseñarlo en la app pasaría por el bus, donde hoy cualquier programa del equipo podría enseñar un código que no es el de Shiro.
- **Los permisos de Twitch caducan a las cuatro horas y el servidor los renueva** mientras se usen; tras un mes sin uso hay que repetir el alta. No caben en `secrets.env`, que lleva claves fijas: van en un archivo propio, junto a él, que escribe el servidor. No va al repositorio, ni al bus, ni al registro, ni a la copia de seguridad. La contraseña de OBS sí es fija y va en `secrets.env`.

### 12. Eventos

| Evento             | Sentido         | Contenido                                                                                                     | Cuándo                                    |
| ------------------ | --------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `live:changed`     | core → clientes | Si la faceta está encendida, el canal (conectado o no, mensajes por minuto), el pánico y lo gastado y su tope | Al cambiar y cuando un cliente se conecta |
| `live:panic`       | cliente → core  | Nada                                                                                                          | Al pulsar el botón de callar              |
| `live:panic-clear` | cliente → core  | Nada                                                                                                          | Al devolverle la voz desde la app         |

- **Ningún evento de un cliente mete texto en un turno público,** salvo el mensaje del propio dueño. Es la regla del ADR 0036 §11.
- **El texto del chat no viaja por el bus en D-1.** Desde D-2, lo que Shiro contesta va en `llm:responded`, ya filtrado; si la app enseña el mensaje elegido, va en un evento que ningún módulo del servidor escucha.
- `live:panic` y `live:panic-clear` no llevan contenido, así que no hay nada que validar. Quién puede mandarlos es de P-40 (§8).
- Los hechos de `obs` van en `sense:changed`, como los de cualquier sentido.

### 13. Qué queda fuera

- Poner sola el modo «en directo» o «jugando» (DJ-0). Este ADR solo deja dicho que, ante la duda, el lado seguro es el público.
- Las reglas del contenido de terceros (IN-7), separar datos de instrucciones (P-33) y los modos de autonomía (IN-8).
- Escuchar de continuo al dueño o al directo, la palabra de activación y aprobar por voz.
- La respuesta por frases para bajar la latencia: se decide en D-2, con medidas, y con su ADR si hace falta.
- Recordar a cada espectador, y apuntes sobre lo que pasa en público.
- Mirar la pantalla y manejar ratón y teclado (D-8), y los directos propios de Shiro (D-9).
- Otras plataformas, un segundo equipo para emitir y un segundo cliente con voz.
- Cómo se ve Shiro en la escena, los subtítulos y su tono con el chat: son de la sesión de diseño, y manda la biblia.

### 14. Enmiendas que anuncia

Cada una viaja como nota fechada en el PR del paso que la cumple.

| ADR                                                                                       | Qué cambia                                                                                                                                                                                                                                                 | Paso |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| [0038](0038-sentidos-fuentes-de-hechos.md)                                                | §4: `obs` es el primer sentido público; sus hechos entran en los dos ámbitos y viajan con un modo público puesto. §8: dónde vive una credencial que caduca; la conexión con Twitch es un WebSocket hacia fuera                                             | D-1  |
| [0036](0036-turnos-propios-e-iniciativa.md)                                               | §3: la tabla gana los disparos de público. §6: la regla 6 sigue callando lo que traen los ADR 0036 y 0037 y, con un modo público, deja empezar los disparos de público; sus reglas, con los tres cambios del §4. §9: la faceta tiene tope y cuenta propios | D-2  |
| [0014](0014-llm-structured-output-text-emotion.md)                                        | La respuesta de un turno público gana `chat`. Con ella, escribir en el canal del directo es salida y no herramienta (ADR 0038 §8)                                                                                                                          | D-2  |
| [0037](0037-memoria-con-tipos-y-ambitos.md)                                               | §6: todo turno público pasa el filtro, que llega aquí; el almacén público guarda lo que deja un turno propio en público, el mensaje con rol de terceros; esas entradas llevan marca de procedencia, no van a Letta y un turno del dueño no las lee         | D-2  |
| [0022](0022-shiro-agentic-tools-fs-shell.md)                                              | Abre las herramientas sobre un servicio con nombre (Twitch y OBS). El permiso depende también de quién abre el turno. Un turno público del dueño recibe las manos del directo y las de recordatorios                                                       | D-3  |
| [0036](0036-turnos-propios-e-iniciativa.md) y [0037](0037-memoria-con-tipos-y-ambitos.md) | Un encargo nace con el ámbito de su turno; uno público se dice en directo                                                                                                                                                                                  | D-3  |

El filtro, la ventana del chat, el silencio de pánico y los subtítulos los construye D-2.

Con el ADR aceptado, el plan de mejora cambia lo que esperan tres pasos, y ya lo recoge en todas las líneas que los nombraban:

- **D-1 deja de pedir P-39.** Solo pide que el dueño apruebe el bloque, cree la cuenta de Shiro y dé la contraseña de OBS.
- **D-2 pide IN-7 además de P-33,** y deja de pedir P-22: el atajo global pasa a ser uno de varios caminos para callarla.
- **Lo que Shiro hace sola con las manos espera a IN-8.**

### Qué viene del dueño y qué propone el agente

| Punto                             | Del dueño                                                                                                  | Propuesta del agente                                                                                                                  |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Que no sea un modo                | «Una capacidad nativa» (2026-11-18)                                                                        | El ámbito público que ya existe, más un sentido, un canal, una iniciativa de público y unas manos                                     |
| Plataforma                        | Twitch con OBS, con la puerta abierta a otras (2026-11-18)                                                 | Un contrato de canal; Twitch es su primera implementación                                                                             |
| El canal y la cuenta              | Canal afiliado; Shiro escribe con una cuenta propia (2026-11-19)                                           | La cuenta del dueño, además, solo para lo que Twitch le reserva y solo desde D-3                                                      |
| Qué hace sin preguntar            | Lo que él pida; lo que proponga ella lo pide, salvo el chat, las encuestas y las predicciones (2026-11-19) | El resultado de una predicción pide permiso. Lo que hace sola espera a IN-8, menos el chat                                            |
| El chat                           | Contenido de terceros: vuelve al modo limitado, que es solo leer (2026-11-19)                              | Siempre `third-party`, también el dueño en su chat. En público, ni leer: ninguna herramienta. No entra en un modelo hasta P-33 e IN-7 |
| Memoria en público                | Separada; la privada lee la pública y no al revés (2026-11-19)                                             | Guarda el mensaje contestado y la respuesta; un turno del dueño no lee ninguno de los dos                                             |
| Quién piensa                      | Ajustable y mixto; hoy, la nube (2026-11-19)                                                               | `live.voice`, aparte del de la iniciativa; de partida, la nube                                                                        |
| Gasto                             | Tope de 10 a 25 USD al mes para la iniciativa (2026-11-19)                                                 | Un tope propio de la faceta, 10 USD de partida                                                                                        |
| Si el chat puede dirigirse a ella | Sin decidir                                                                                                | Nombrarla cuenta y no obliga; los puntos del canal, con D-3                                                                           |
| Juegos                            | Las cuatro formas, de forma progresiva y según las pruebas (2026-11-18)                                    | El marco; el primer juego se elige en D-5                                                                                             |
| El filtro                         | —                                                                                                          | Listas del dueño, en la entrada y en la salida, por construcción; si falla, calla                                                     |
| El pánico                         | —                                                                                                          | Un estado del servidor. Callarla, por varios caminos; devolverle la voz, solo él desde la app                                         |
| Encargos en directo               | —                                                                                                          | Los que se piden en público se dicen en público; los privados esperan                                                                 |
| Qué oye                           | —                                                                                                          | Solo lo que el dueño le dirige; no el micrófono ni el directo                                                                         |
| Encender y dar de alta            | —                                                                                                          | En el archivo y en la terminal, hasta que el bus tenga token                                                                          |

El filtro y el pánico salen de la propuesta de la sesión de diseño, que los da por innegociables.

### Lo que decidió el dueño (2026-12-11)

La propuesta traía seis preguntas, cada una con una respuesta propuesta. Al aceptar el ADR las dejó como estaban («Sí, acéptalo»), y con ellas el resto de lo que propone el agente, que está en la tabla de arriba:

1. **Modelo de la nube en directo, con un tope propio.** `live.monthly_cap_usd`, 10 USD al mes de partida, aparte de los 10 de la iniciativa. Qué modelo, con pruebas en D-2.
2. **El chat puede nombrarla.** Eso sube el mensaje en la lista, sin obligarla a contestar. Los puntos del canal, con D-3.
3. **Qué hace sola:** su lista del 2026-11-19 (el chat, las encuestas y las predicciones), con una precisión: dar el resultado de una predicción pide su permiso. Mientras no exista IN-8, sola solo habla y escribe en el chat.
4. **Dos cuentas de Twitch.** Una para Shiro, que crea él, desde D-1. Un permiso de su propia cuenta desde D-3, para encuestas, predicciones y marcadores. El alta, por la terminal.
5. **El filtro:** listas suyas en un archivo local, una de ellas con lo privado que no debe salir. Sin listas, la faceta no habla. Lo filtrado se sustituye por una palabra.
6. **La memoria pública guarda del chat** solo el mensaje al que Shiro contestó, con el nombre visible de quien lo escribió, y su respuesta. Nada más, y sin memoria por espectador. No va a Letta. En privado Shiro no lo recuerda, y en un turno del dueño no puede leerle el chat. Su regla del 2026-11-19 admitía otra vía, leerlo en un turno sin herramientas: queda para IN-7.

Aceptar el ADR no aprueba el bloque 6: D-1 no empieza hasta que el dueño lo diga.

## Alternativas consideradas

- **Un «modo directo» aparte**, con su propio bucle, su memoria y su personaje, como las recreaciones abiertas de Neuro-sama. El dueño pidió lo contrario, y duplicaría la cola, la voz, el tope y la separación de la memoria que ya existen.
- **El chat como un sentido más del ADR 0038.** Un sentido guarda un estado de datos cerrados y no trae texto hasta IN-7; el chat es un flujo de texto de otros y tiene salida. Forzarlo obligaría a romper las dos reglas que hacen seguros a los sentidos.
- **Leer el chat desde la ventana** (una extensión del navegador, o un panel de OBS) y mandarlo por el bus. Cualquier programa del equipo podría inventarse mensajes: es lo que cierran P-39 y P-40.
- **La conexión antigua del chat (IRC).** Sigue funcionando, pero Twitch recomienda hoy la otra, que además trae los borrados de los moderadores con el mismo permiso.
- **Solo la moderación de Twitch.** No ve lo que Shiro dice con la voz.
- **Solo un modelo que modere**, sin listas. Cuesta tiempo y dinero en cada frase y, si el proveedor falla, hay que elegir entre callar o dejar pasar. Queda como segunda capa, a decidir con pruebas.
- **Una herramienta de red general** con la que el modelo llame a lo que haga falta. Pone al modelo a elegir direcciones; es justo lo que el ADR 0022 dejó cerrado.
- **Las encuestas como un campo más de la respuesta**, igual que el chat, para no esperar a IN-8. Sería saltarse por la puerta de atrás la regla de que un turno que abre Shiro no actúa hasta que existan los modos de autonomía.
- **Que el chat apruebe o vote lo que hace Shiro.** El resultado de una encuesta es un dato que ella puede comentar; no es un permiso.
- **Un solo tope de gasto, el de la iniciativa.** Un par de directos se lo comerían y Shiro dejaría de hablar en privado el resto del mes.
- **El pánico solo como atajo global de la app.** El dueño usa la app en un navegador, donde no hay atajos globales, y el plugin espera a P-22. Con varios caminos, y uno de ellos en OBS, no depende de eso.
- **Que un turno del dueño lea lo que Shiro habló con el chat**, rotulado como dato. Shiro lo recordaría en privado, pero un turno del dueño tiene herramientas y esa respuesta salió de un modelo que acababa de leer a desconocidos. Se reabre en IN-7.
- **Guardar todo el chat en la memoria pública.** Son datos de otras personas, ruido, y un sitio donde una inyección se queda a vivir.

## Consecuencias

### Positivas

- No hay un segundo sistema: la cola, la memoria, la voz, el gasto y la presencia son los que ya existen.
- Lo privado no sale por tres barreras que no dependen de que el modelo se porte bien: el ámbito del turno, la vista de la memoria y el filtro, que es un paso obligado.
- **D-1 se puede hacer sin esperar a ninguna fase:** solo lee, y sin texto.
- Callar a Shiro no depende del modelo, de la app ni de un plugin.
- Otra plataforma, o un canal de Discord, es otra implementación del mismo contrato.

### Negativas / Riesgos

- **Copresentar queda lejos.** D-2 espera a P-33 y a IN-7, que no están aprobados, y lo que Shiro hace sola con las manos, a IN-8.
- **Un filtro de listas no entiende el sentido.** Una frase puede ofender sin ninguna palabra de la lista. Quedan el tono del personaje, el pánico y, si las pruebas lo piden, la segunda capa.
- **La inyección por el chat se acota, no se elimina.** Con P-33 el texto entra como dato, pero un modelo puede hacerle caso igual. Lo que puede conseguir: que Shiro diga algo o lo escriba en el chat, siempre tras el filtro; y, con IN-8, una encuesta o una predicción, que se deshacen. Lo que deja en la memoria pública solo lo leen otros turnos propios en público (§9).
- **En privado, Shiro no se acuerda de lo que habló con el chat, y el dueño no puede pedirle en un turno suyo que se lo lea o se lo resuma.** Es el precio de que nada de lo que entra por el chat llegue a un turno con herramientas. Lo reabre IN-7.
- **Credenciales nuevas en el equipo:** la cuenta de Shiro y, desde D-3, un permiso de la cuenta del dueño, en un archivo que el servidor reescribe. Con ese permiso, lo que Shiro haga en Twitch consta como hecho por él.
- **La latencia.** Con unos cinco segundos y medio por turno, puede que copresentar no sea creíble sin la respuesta por frases.
- **El gasto.** Con la voz, un directo puede costar varios dólares, y el nivel gratuito de voz de hoy no aguanta uno.
- **El dueño tiene que mantener las listas** del filtro y la tabla de escenas.
- **Las normas de Twitch cambian** y pueden pedir cosas que este ADR no prevé.
- **Hasta P-40, cualquier programa del equipo puede devolverle la voz** o quitar el modo público.
- **Guardar el nombre de un espectador** es guardar un dato de otra persona, aunque sea público.

### Neutrales

- El bloque `live:` se suma a los que ya tienen validación propia en la raíz del archivo: `senses`, `initiative` y `notes`.
- `IPublicChannel` es una interfaz nueva del core, sin ranura de un único activo.
- La app gana una vista de la faceta; su sitio definitivo llega con el rediseño.
- Se puede probar con el canal sin emitir: el chat existe igual.

## Notas de implementación

- **Contratos y tipos:** `packages/core/src/interfaces/IPublicChannel.ts` y `packages/core/src/types/live.ts`; el esquema de ajustes, junto al de `senses`.
- **El filtro y el selector:** en `packages/core/src/modules/live/`, sin red. El filtro es una función pura con su batería de casos.
- **El lector de OBS y el canal de Twitch:** en `packages/core-host/src/live/`, cableados en `bootstrap.ts` como los sentidos. Sin dependencia nueva si basta con lo que ya traen Node y el servidor; si D-1 quiere una biblioteca, lo justifica en su PR.
- **El alta:** un guion de `npm run`, con el código de dispositivo de Twitch.
- **Tests:** un canal de mentira y una batería común, como la de los sentidos. Y cuatro contratos: ningún evento de un cliente mete texto en un turno público; un turno público no se entrega sin pasar el filtro; lo que deja un turno propio en público no llega a un turno del dueño; y el pánico corta y no se quita solo.
- **La marca de procedencia** va en los metadatos de la entrada. La lectura con filtros del ADR 0037 gana ese filtro, y el envío a Letta se salta esas entradas, en el primer intento y en los reenvíos de lo pendiente.
- **Tabla SEC:** D-1 abre una fila nueva (una conexión con credenciales a un servicio de fuera y texto de terceros en la memoria del proceso).
- **Lo comprobado en Twitch (2026-12-10):** el chat se lee con una suscripción por WebSocket y un permiso de usuario (`user:read:chat`) y se escribe con otro (`user:write:chat`); las encuestas (`channel:manage:polls`) y las predicciones (`channel:manage:predictions`) piden el permiso del dueño del canal; los clips, `clips:edit`; los marcadores, `channel:manage:broadcast`. El alta sin puerto es el «código de dispositivo», y sus permisos duran cuatro horas.

## Referencias

- [Plan de mejora, vía de iniciativa](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos): bloque 6, pasos D-0 a D-9.
- [Propuesta de directos y juegos](../design/propuesta-directos-y-juegos.md) y [de vida propia](../design/propuesta-vida-propia.md).
- [ADR 0014](0014-llm-structured-output-text-emotion.md): la respuesta estructurada.
- [ADR 0022](0022-shiro-agentic-tools-fs-shell.md): herramientas y lo que dejó fuera.
- [ADR 0027](0027-autenticacion-token-bus-stt-multicliente.md): token, bind y `Origin`.
- [ADR 0035](0035-avatar-eleccion-de-modelo-en-caliente.md): modos de actividad.
- [ADR 0036](0036-turnos-propios-e-iniciativa.md): turnos, disparos, cuándo calla y el tope.
- [ADR 0037](0037-memoria-con-tipos-y-ambitos.md): ámbitos y memoria pública.
- [ADR 0038](0038-sentidos-fuentes-de-hechos.md): el contrato de los sentidos y la red.
- [Revisión de seguridad](../security-review-2026-07.md): filas SEC-01, SEC-17, SEC-19 y SEC-21.
- Twitch: [chat](https://dev.twitch.tv/docs/chat/), [permisos](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/) y [suscripciones por WebSocket](https://dev.twitch.tv/docs/eventsub/handling-websocket-events/).
- [obs-websocket](https://github.com/obsproject/obs-websocket) y [SDK de juegos de Neuro-sama](https://github.com/VedalAI/neuro-sdk).

## Nota 2026-12-11 — D-1: cómo lee el sentido de OBS

Lo que el paso D-1 concretó del §2 y del §11 al escribir el sentido `obs`. Son decisiones del agente, a revisar por el dueño.

- **Dos ajustes más que los del §11:** `port` (4455 de partida) y `shiro_audio_source`, el nombre que tiene en OBS la fuente por la que sale la voz de Shiro. Sin él, el sentido no dice si está silenciada.
- **La contraseña va en `OBS_WEBSOCKET_PASSWORD`,** en el `.env` o en `secrets.env`. No se puede poner en la configuración ni por el bus: `secrets.env` gana una lista de claves que solo se escriben a mano, que el servidor carga y conserva y que el asistente de claves no toca.
- **OBS cerrado no es un fallo:** el sentido dice que no hay directo. Sí son fallos una contraseña que no vale, otro programa en ese puerto, una respuesta que no se entiende y una fuente de audio que no existe con ese nombre.
- **Solo pregunta tres cosas** (si emite, la escena y si esa fuente está silenciada), cada 5 segundos de partida, por una conexión que mantiene abierta y sin suscribirse a ningún evento. No hay dependencia nueva: usa el `ws` que ya trae el servidor.
- **Lo que llega a un modelo** es que hay directo y la escena, con el nombre que le dio el dueño; una escena que no está en su tabla es «otra escena». Sin directo no hay línea. Que la voz esté silenciada viaja en `sense:changed` y no entra en el contexto.
- **`switchable` existe ya** en la tabla de escenas y no hace nada hasta D-3.
- **Sin probar con un OBS de verdad:** las pruebas hablan con uno de mentira que sigue el protocolo. Tampoco con el binario instalado.

## Nota 2026-12-11 — D-1: el alta de la cuenta de Shiro y sus permisos

Lo que el paso D-1 concretó del §11 al escribir el alta por terminal y la renovación de los permisos. Son decisiones del agente, a revisar por el dueño.

- **El alta es `npm run twitch:login`.** Le hace falta el identificador de una aplicación de Twitch, que registra el dueño en la consola de Twitch como cliente público: no tiene secreto que guardar. Se le pasa con `--client-id` o en `TWITCH_CLIENT_ID`.
- **Pide un solo permiso: leer el chat** (`user:read:chat`). Escribir en él es de D-2 y pedirá repetir el alta.
- **El archivo es `twitch-tokens.json`,** en la carpeta desde la que arranca el servidor. Va sin cifrar, como `secrets.env`, y guarda también el identificador de la aplicación: el servidor no necesita más configuración que el alta. En Windows lo protegen solo los permisos de su carpeta.
- **El permiso de renovación vale una sola vez:** cada renovación trae otro. Si el par nuevo no se puede guardar, el servidor lo conserva en memoria y lo vuelve a intentar; si se reinicia antes de conseguirlo, hay que repetir el alta.
- **Si el dueño borra o repite el alta con el servidor en marcha, manda lo que hizo él.**
- **En la terminal salen** la dirección donde confirmar, el código corto y el nombre de la cuenta con la que quedó hecha. El código de dispositivo y los permisos no se escriben nunca, tampoco en un error.
- **Sin probar con Twitch de verdad:** las pruebas hablan con uno de mentira. La cuenta de Shiro y la aplicación las crea el dueño.

## Nota 2026-12-11 — D-1: cómo cuenta el canal de Twitch

Lo que el paso D-1 concretó del §2 al escribir el canal. Son decisiones del agente, a revisar por el dueño.

- **Lee el chat por EventSub,** la vía de Twitch para recibir avisos por un WebSocket que abre el servidor: se conecta a `eventsub.wss.twitch.tv` y pide a `api.twitch.tv` los mensajes del canal del dueño. No hay dependencia nueva: usa el `ws` que ya trae el servidor.
- **De cada aviso se queda con el identificador que le pone Twitch** y con la hora a la que llegó, durante un minuto y con un tope de 6.000, para no contar dos veces el mismo. Un identificador de más de 128 caracteres no se cuenta. Del contenido del aviso (el texto, quién lo escribió) no se usa ni se guarda nada.
- **Lo que cuenta es «mensajes en el último minuto».** No avisa de cada mensaje: quien lo quiera saber se lo pregunta.
- **Se reconecta solo,** con esperas cada vez más largas, de un segundo a cinco minutos, y obedece a Twitch cuando le pide mudarse a otra dirección, siempre que sea `wss`, de `twitch.tv` y sin puerto ni credenciales. El plazo de silencio que anuncia Twitch se le cree hasta diez minutos. La espera se dobla con cada fallo o caída y vuelve al mínimo cuando una conexión aguanta un minuto: si Twitch acepta y enseguida corta, no se le llama cada segundo.
- **Si falta el alta o Twitch ya no acepta el permiso,** el canal dice que hay que repetir el alta y mira cada minuto si ya se hizo. El permiso que Twitch rechazó no lo vuelve a usar.
- **Avisos de hasta 256 KiB** y un tope de 15 segundos en cada llamada. En el registro solo salen frases fijas y el código de estado de Twitch.
- **Sin probar con Twitch de verdad:** las pruebas hablan con un EventSub de mentira que sigue el protocolo.

## Nota 2026-12-11 — D-1: lo que trae `live:` y cuándo se conecta el canal

Lo que el paso D-1 concretó del §11 y del §12 al montar el canal en el arranque. Son decisiones del agente, a revisar por el dueño.

- **De `live:` solo existen, por ahora, `enabled` y `twitch`** (con su `enabled` y su `channel`). Lo demás del §11 (`voice`, `monthly_cap_usd`, `min_interval_seconds` y `filter`) llega con D-2, que es quien lo usa; hasta entonces el archivo no lo admite.
- **Hacen falta los dos interruptores:** `live.enabled` y `live.twitch.enabled`. Y el alta de la cuenta de Shiro, que es aparte.
- **El canal se conecta solo mientras hay un modo público puesto** y se desconecta al quitarlo: sin directo no hay nada que contar.
- **`live:changed` lleva, en D-1,** si la faceta está encendida y, del canal, cómo va y cuántos mensajes llegaron en el último minuto. El pánico y lo gastado llegan con D-2.
- **El recuento se mira cada 5 segundos** y el evento solo viaja cuando algo cambia, además de cuando un cliente se conecta.

## Nota 2026-12-11 — D-1 queda hecho

El paso D-1 está implementado. Es el primer paso del ADR y solo mira: Shiro no dice ni hace nada en público.

- **El sentido `obs`** (§2): si el dueño emite, qué escena se ve y, si se le da el nombre de la fuente, si la voz de Shiro está silenciada. Es el primer sentido público. Se enciende en `senses.obs`.
- **El canal del chat de Twitch** (§2): se conecta con la cuenta de Shiro mientras hay un modo público puesto y cuenta los mensajes del último minuto. No guarda su texto ni quién los escribe, y nada de ello llega a un modelo, al bus, a la memoria o al registro. Se enciende en `live:`.
- **El alta de la cuenta de Shiro** (§11): una vez, por terminal, con `npm run twitch:login`. El servidor renueva el permiso solo.
- **La app** enseña en Setup → Directo lo que dice OBS, cómo va el canal y sus mensajes por minuto, y la cabecera avisa si OBS emite sin un modo público puesto (§1). No cambia el modo: lo sigue poniendo el dueño.

Todo viene apagado. Lo que D-1 concretó está en las notas de arriba y en las del 2026-12-11 del [ADR 0038](0038-sentidos-fuentes-de-hechos.md), con las decisiones del agente que el dueño tiene por revisar.

**Sin probar con un OBS ni con un Twitch de verdad**, ni con la app real del dueño ni con el binario instalado: las pruebas usan un OBS y un Twitch de mentira. Para probarlo, el dueño crea la cuenta de Twitch de Shiro, registra la aplicación en Twitch, hace el alta y activa el servidor WebSocket de OBS. La guía está en el [README](../../README.md#configuración).

Queda el resto del ADR: D-2 a D-8. D-2 no se arranca sin que el dueño apruebe lo que pide (P-33, IN-7 y la latencia medida).
