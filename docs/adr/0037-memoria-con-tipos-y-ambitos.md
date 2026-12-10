# ADR 0037: Memoria con tipos y ámbitos — apuntes y memoria pública

- **Status**: Accepted (implementado: ME-1 a ME-4)
- **Fecha**: 2026-12-07
- **Decidido por**: Pipelol0723

> **Estado (2026-12-07):** el dueño aceptó la decisión el 2026-12-07, con cinco
> respuestas que cambian dos puntos de la propuesta: están en «Lo que decidió
> el dueño» y ya van aplicadas en el texto. **Sin implementar**: la cumplen los
> pasos ME-1 a ME-4 de la
> [vía de iniciativa](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos)
> del plan de mejora. La propuesta la escribió un agente ese mismo día a partir
> de lo que el dueño decidió el 2026-11-19. La tabla «Qué viene del dueño y qué
> propone el agente» separa lo uno de lo otro; lo que propuso el agente quedó
> aceptado con el ADR.

## Contexto

El bloque 2 quiere tres cosas: que Shiro **retome temas** que quedaron a medias, que **se acuerde de fechas** y que exista una **memoria pública separada** para directos, juegos y chats. Hoy Shiro recuerda lo dicho, por reciente o por parecido, y avisa de los recordatorios que se le piden (IN-6). Para lo demás le faltan piezas (comprobado en el código el 2026-12-07):

- **La memoria son turnos, tal cual.** Lo que dice el dueño, lo que contesta Shiro y lo que hace una herramienta se guarda como filas de la tabla `messages` del SQLite local (`memory.db`, esquema en la versión 1): quién lo dijo, el texto, la hora y unos metadatos libres. Cada fila se envía además a Letta como un texto con etiquetas: su id y su rol, y una más si Shiro lo dijo por su cuenta.
- **Solo hay dos lecturas, y casi sin filtros.** Lo reciente sale de SQLite (los últimos 10, con la configuración del repositorio) y lo parecido sale de Letta (3). Lo único que se puede pedir es «los últimos N», quitando el mensaje que se está contestando: no se puede leer por rol, por periodo ni por origen. Un turno propio solo lleva lo reciente.
- **Nada dice de qué va un turno**, si dejó algo abierto ni para qué día.
- **Hay un solo almacén**, y nada marca qué puede decirse delante de otros. La [propuesta de directos](../design/propuesta-directos-y-juegos.md) lo pone como lo más delicado: en público, la memoria privada no puede salir.
- En el mismo archivo ya viven, con tabla propia, el gasto, el regulador de la iniciativa y los recordatorios (ADR 0036).

El [ADR 0036](0036-turnos-propios-e-iniciativa.md) dejó para este dos cosas concretas: la fila de la memoria en su tabla de disparos (§3: qué tipos hay, cómo llegan y qué confianza tienen) y, en su §13, «qué `trust` tiene lo que nace de la memoria privada».

Lo que el dueño ya decidió y este ADR respeta:

- **2026-11-19, en público:** «Una memoria pública separada para directos, juegos y chats. La memoria interna puede leer la pública; la pública no lee la interna.»
- **2026-11-19, retención** (nota de esa fecha en el [ADR 0017](0017-memoria-persistente-local-y-letta.md)): se guarda todo y borrar es una opción suya; nada se borra solo.

**Lo que no sabemos.** Si un modelo saca bien temas y fechas de una conversación real (no se ha probado). Cuánto cuesta (no se ha medido). Cómo se porta Letta con dos agentes a la vez (no se ha probado). Y cómo serán los directos por dentro: su ADR (D-0) se escribe después de este.

## Decisión

**La memoria gana dos cosas, y los turnos guardados no cambian de forma: _apuntes_ con tipo, estado y fecha, que Shiro saca de la conversación en un repaso, y _dos ámbitos_, privado y público, en dos almacenes separados donde lo público nunca lee lo privado.**

### 1. Qué cambia y qué no

- **Los turnos siguen igual.** Se guardan en orden, como hoy; la tabla `messages` no gana columnas ni roles. Sigue siendo el registro de la conversación (ADR 0017, nota del 2026-11-19).
- **Lo nuevo va aparte:** una tabla de apuntes (§2) y un segundo almacén (§6).
- Una entrada leída de la memoria lleva un campo más, `scope` (`private` o `public`), que pone el almacén del que sale. Sin él, es privada.

### 2. Apuntes

Un **apunte** es una línea que Shiro escribe para sí misma sobre algo de la conversación a lo que merece la pena volver. Hay dos tipos:

| Tipo (`kind`) | Qué es                                                   | Ejemplo                                          |
| ------------- | -------------------------------------------------------- | ------------------------------------------------ |
| `topic`       | Un tema abierto: quedó a medias o falta saber cómo acabó | «Iba a probar la voz nueva y a contarme qué tal» |
| `date`        | Una fecha que importa                                    | «El viernes tiene un examen», «su cumpleaños»    |

Cada apunte guarda:

| Campo                      | Qué es                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `id`, `kind`               | Identificador y tipo                                                                                              |
| `text`                     | De qué va, en una línea de 200 caracteres como mucho. Lo escribe el modelo del repaso (§3)                        |
| `state`                    | `open` (abierto), `closed` (se resolvió, o la fecha pasó) o `dropped` (dejó de tener sentido)                     |
| `due_on`                   | Un día del calendario local. En una fecha es obligatorio; en un tema es opcional y significa «no lo saques antes» |
| `yearly`                   | Solo en fechas: se repite cada año (un cumpleaños)                                                                |
| `importance`               | `low`, `normal` o `high`, como en los recordatorios                                                               |
| `source_ids`               | Las entradas de la memoria de las que salió, para poder enseñar de dónde viene                                    |
| `created_at`, `updated_at` | Cuándo se apuntó y cuándo cambió por última vez                                                                   |
| `raised_at`, `raise_count` | Cuándo lo sacó Shiro por su cuenta la última vez, y cuántas veces lleva                                           |

- **Días, no horas.** Un apunte trabaja con días, los del reloj local del servidor (el mismo con el que ya le dice la hora al modelo). Quien quiera una hora exacta pide un recordatorio (IN-6): un recordatorio es un encargo del dueño y se dice siempre; un apunte es cosa de Shiro, y que lo saque ella lo regula la iniciativa (§5).
- **Nada se borra solo.** Los apuntes cerrados o descartados se quedan en la tabla, como los turnos; no entran en ningún contexto. Borrar es del dueño (§9).
- **Límites de partida:** 50 apuntes abiertos, 200 caracteres y `due_on` a dos años vista como mucho. Con el cupo lleno, el repaso puede cerrar y corregir, pero no abrir.
- **Caducidad de partida.** Un tema pasa a `dropped` a los 30 días sin cambios, contados desde su `due_on` si lo tiene y es posterior; también si Shiro lo sacó dos veces y el dueño no lo recogió. Una fecha vale su día y los dos siguientes; al tercero pasa a `closed` o, si es anual, salta al año siguiente y sigue abierta (un 29 de febrero cae en 28 los años que no lo tienen).
- **Dónde viven:** en una tabla `notes` del SQLite privado, dentro del esquema con versión, que pasa a la 2. La migración solo crea la tabla y deja antes la copia de seguridad que ya prevé el ADR 0017. Van dentro del esquema de la memoria, y no en una tabla suelta como el gasto o los recordatorios, porque se borran con los turnos en una sola operación (§9).
- **No van a Letta.** Son pocos y se leen enteros; no hace falta buscarlos por parecido. Tampoco hay apuntes en el almacén público.

### 3. El repaso

Los apuntes no los escribe el turno de conversación. Los escribe un **repaso**: una llamada aparte a un modelo, cuando la conversación hace una pausa, que lee lo hablado desde el repaso anterior y propone qué apuntar, qué corregir y qué cerrar.

- **Cuándo.** Cuando pasan 10 minutos sin ningún turno, hay al menos un mensaje del dueño sin repasar y la cola está vacía. También al arrancar, si quedó algo sin repasar. Nunca dos a la vez. Si llega un turno, el repaso se corta y se repite en la siguiente pausa: el dueño va primero.
- **Qué lee.** Los mensajes del dueño y las respuestas de Shiro del almacén privado que estén sin repasar, de la más antigua a la más reciente y 40 como mucho por repaso; los apuntes abiertos; y la fecha de hoy. Si quedan más, sigue en la pausa siguiente. Lo que lleve más de 7 días sin repasar se da por repasado: el repaso no se pone al día con lo viejo.
- **Qué no lee.** Las acciones de herramientas (su salida puede ser un archivo entero, escrito por cualquiera). Las respuestas de Shiro de un turno que usó herramientas o que llevaba memoria pública en su contexto: se guardan marcadas para eso. Y nada del almacén público.
- **Qué puede hacer.** El modelo propone cambios en los apuntes: abrir, corregir o cerrar (`closed` o `dropped`). El servidor valida cada uno y solo toca apuntes: el repaso no puede borrar nada ni cambiar un turno. Lo que no encaja se descarta sin tumbar el resto. Hasta dónde llegó se guarda junto con los cambios, en la misma operación.
- **Quién lo hace.** Un ajuste, `reviewer`: `cloud`, `local` o `none`. Por ahora, `cloud` (decisión del dueño, 2026-12-07). No lleva el prompt del personaje: es una tarea de extracción.
- **Qué sale del equipo.** Con `cloud`, cada repaso manda al proveedor del modelo hasta 40 entradas de la conversación privada y los apuntes abiertos, **también las que contestó el modelo local**. Es un envío nuevo: hoy un turno que contesta el local no sale del equipo por sí solo.
- **Cuándo está encendido.** Siempre que `reviewer` no sea `none`, **también con la iniciativa apagada** (decisión del dueño, 2026-12-07: apuntar sí, retomar no). La iniciativa regula que Shiro saque los apuntes (§5), no que los escriba. Para que no apunte ni gaste: `reviewer: none`.
- **Gasto.** Se anota a nombre de Shiro y cuenta para su tope del mes, con cualquier nivel de iniciativa. Amplía el ADR 0036 §9, que reserva ese tope a los turnos propios: el repaso no es un turno. Con el tope alcanzado, o si no se sabe cuánto lleva gastado, no hay repaso.
- **Si falla.** No pasa nada a la vista: se anota en el log y se reintenta en la siguiente pausa. Tras tres fallos seguidos con las mismas entradas, se dan por repasadas para no atascarse.
- **Dónde empieza.** En el momento de activarlo. No repasa hacia atrás lo que ya había guardado (§8).

### 4. Dónde se usan los apuntes

- **En los turnos del dueño, en privado:** el contexto lleva, junto a lo que aporta la memoria, hasta 5 apuntes abiertos (primero las fechas de los próximos 7 días; después, por importancia). Así Shiro sabe qué hay pendiente aunque no lo saque ella, y si el dueño pregunta por una fecha la tiene delante. No hace otra llamada al modelo: se leen de SQLite y añaden unas líneas al turno. Vale también con la iniciativa apagada.
- **En los turnos propios:** el apunte que motiva el turno (§5), y solo ese.
- **Nunca en un turno público** (§6).
- Entran igual que el resto de la memoria: como texto con su rótulo, en el mismo sitio. Hoy ese sitio es el de las instrucciones del modelo; separarlo es de P-33, que escribirá el ADR 0031.

### 5. Disparos de la memoria

Completa la fila «Memoria» de la tabla del ADR 0036 §3, que pasa a ser dos:

| Sentido            | Hecho                                                   | Cómo llega                                              | Disparo (`kind`) | `trust`    | Clase      | Paso |
| ------------------ | ------------------------------------------------------- | ------------------------------------------------------- | ---------------- | ---------- | ---------- | ---- |
| Memoria (`memory`) | Hoy es una fecha apuntada, o pasó hace dos días o menos | Consulta de la tabla de apuntes, cuando hay una ocasión | `date`           | `internal` | Espontáneo | ME-3 |
| Memoria (`memory`) | A un tema abierto le toca                               | Consulta de la tabla de apuntes, cuando hay una ocasión | `topic`          | `internal` | Espontáneo | ME-3 |

- **Son espontáneos.** Valen todas las reglas del ADR 0036 §6 (el dueño delante, sin mensaje a medias, la voz libre, el intervalo, no insistir), el regulador y el tope de gasto. Con la iniciativa en `off` Shiro no retoma nada, aunque siga apuntando (§3).
- **No tienen reloj propio y no suben la frecuencia.** Solo se miran cuando ya había ocasión de decir algo espontáneo: al abrir la app, al volver o tras un silencio largo. Si en ese momento hay un apunte al que le toca, el turno se abre por el apunte en vez de por el motivo genérico: es un solo turno y un solo intento. «Alrededor de una vez por hora» sigue siendo lo que decidió el dueño.
- **Hacen falta dos cosas encendidas:** el tipo del apunte (`date` o `topic`) y la ocasión (`greeting`, `return` o `silence`). Si el ajuste fino apaga una ocasión, tampoco sale un apunte en ella.
- **Cuándo le toca a un tema:** llegó su `due_on`, o no lo tiene y lleva al menos 12 horas sin cambios (para no volver sobre lo que se acaba de hablar); no se sacó en los últimos 3 días; y se ha sacado menos de dos veces.
- **Cuándo le toca a una fecha:** en su día y en los dos siguientes; pasado el día, ya como «¿cómo salió?».
- **Orden:** primero las fechas, después los temas; a igualdad, lo más importante y lo más antiguo.
- **Pasan por el juicio barato** (ADR 0036 §5), que recibe el apunte: «¿sigue viniendo a cuento?». Un «no» aplaza ese apunte un día y gasta la ocasión, como cualquier «no» (regla 7 del §6): no se abre otro turno en su lugar. Con `initiative.judge: none` no se pregunta a nadie y el apunte va directo al turno propio, que todavía puede callar.
- **Se da por sacado** en cuanto el turno entrega su texto, una sola vez, aunque después se corte la voz. Lo que el dueño conteste lo verá el siguiente repaso, que es quien cierra el apunte o lo deja abierto.
- **Lo que no pudo decirse no se pierde.** El apunte sigue abierto en su tabla y se mira otra vez en la siguiente ocasión, con su importancia y su caducidad. Así cumple este ADR el «sí se guardarán» que el ADR 0036 §6 dejó dicho para los tipos del bloque 2: la tabla de apuntes hace de pendientes. El turno de pendientes sigue siendo solo de los encargos, que van primero.
- **En qué nivel entra cada cosa** (lo pedía el ADR 0036 §8). El repaso no depende del nivel (§3); los disparos, sí:

| Nivel             | Qué añade este ADR                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| `off`             | Shiro apunta y sus apuntes entran en los turnos del dueño. Ningún disparo: no saca nada por su cuenta |
| `low`             | Lo mismo. Shiro saluda como hasta ahora, pero no abre turnos por sus apuntes                          |
| `normal` y `high` | Además, saca las fechas y retoma los temas                                                            |

El ajuste fino por tipo (`initiative.kinds`) gana `date` y `topic`, y manda sobre el nivel como ya hace con los demás tipos: con él se pueden tener, por ejemplo, fechas en `low`, que saldrían al abrir la app.

**Por qué `internal` y no `third-party`.** Un apunte lleva texto, y `internal` se definió como «sin texto de nadie». Se amplía con estas condiciones:

1. Sale solo del almacén privado. El repaso lee lo que dijo el dueño y lo que dijo Shiro, menos las respuestas marcadas (§3).
2. Es una línea de 200 caracteres que entra como dato: es el motivo del turno, **no amplía lo que ese turno puede hacer**. Hoy un turno propio no recibe herramientas; cuáles podrá recibir es de IN-8.
3. Cuando existan turnos nacidos de contenido de terceros (IN-7), sus entradas se guardan marcadas y el repaso se las salta.

**No es una barrera completa.** El dueño puede repetir de viva voz algo que escribió otro, y una respuesta sin marcar puede apoyarse en un recuerdo que sí venía de una herramienta. Lo que acota el daño es que el apunte es corto y no da permisos. La barrera de verdad son P-33 y las reglas de IN-7.

Lo que nazca del almacén público es `third-party`, como ya dice el ADR 0036 §3.

### 6. Ámbitos: dos almacenes

- **Privado:** el de hoy (`memory.db` y su agente de Letta). **Público:** uno nuevo, con su propio archivo SQLite y su propio agente de Letta. Mismo código, dos instancias; no comparten tablas, ni agente, ni marcas de sincronización. El servidor no arranca si los dos apuntan al mismo archivo o al mismo agente.
- **Cada turno tiene un ámbito**, `private` o `public`, que fija el servidor al aceptarlo y no cambia. Va con el turno, como su origen. **No lo decide el modelo ni el texto del mensaje.**
- **Un turno es público** si el dueño tiene puesto un modo de actividad (ADR 0035 §3) de los que un ajuste marca como públicos, o si nace de un sentido que es público por naturaleza (el chat de un directo, un canal de Discord), cosa que declarará cada sentido (SE-0 y D-0). Todo lo demás es privado. Por ahora el ajuste solo marca «en directo» (`streaming`); el dueño puede añadir «jugando» (`gaming`) (decisión suya, 2026-12-07). En lo que sigue, «modo público» es cualquier modo de actividad marcado así.
- **Lo que hace cada uno:**

| Turno   | Lee                                                    | Guarda en       | Apuntes en su contexto |
| ------- | ------------------------------------------------------ | --------------- | ---------------------- |
| Privado | El almacén privado y el público (lo público, rotulado) | Almacén privado | Sí (§4)                |
| Público | Solo el almacén público                                | Almacén público | No                     |

- **Separado por construcción, no por filtro.** El código de un turno no recibe «la memoria» sino una vista: la privada escribe en el privado y lee de los dos; la pública solo conoce el almacén público. Así, un filtro olvidado no puede meter un recuerdo privado en un turno público.
- **Cómo se juntan los dos al leer en privado.** Lo reciente son los últimos N entre los dos almacenes, por hora, con el límite de hoy. Lo parecido se pide a cada almacén por separado, con su límite (de partida, 3 del privado y 2 del público).

La vista no basta: hay más caminos por los que algo privado puede salir en un directo. ME-4 los cierra todos antes de dar el control del modo:

- **Lo que el servidor manda a la app.** Con el modo público puesto no salen ni el historial privado ni los apuntes: el servidor manda el historial público y una lista de apuntes vacía. Al cambiar de modo manda lo del ámbito nuevo, y la app sustituye lo que enseñaba. No vale con ocultarlo en la ventana.
- **Lo que ya estaba en marcha.** Al poner un modo público, los turnos privados en cola o a medias se cancelan como con `turn:cancel` (lo que no se entregó no sale, y la voz se corta). Solo entonces el servidor confirma el modo. Un encargo cortado así vuelve a pendientes.
- **Lo espontáneo y los encargos.** Lo espontáneo calla mientras el dueño juega o está en directo (regla 6 del ADR 0036 §6), y los encargos esperan a que se quite el modo público (la tabla del mismo §6 lo dice para el directo; vale igual para «jugando» si se marca como público). Las dos reglas están escritas y sin código: llegan con ME-4. Con ellas, hasta D-0, en público solo hay turnos del dueño y avisos del sistema.
- **Las herramientas.** Un turno público no recibe ninguna hasta D-0. Hoy la de listar recordatorios diría en voz alta los privados, y la de leer archivos, cualquier archivo permitido.
- **Los datos del momento.** El «cuánto hace del último mensaje» de un turno público cuenta solo mensajes públicos.

Y dos límites:

- **Ningún texto de terceros entra en ningún almacén hasta que P-33 esté hecho.** Hasta entonces el almacén público solo guarda lo que dicen el dueño y Shiro con un modo público puesto. Quién más puede hablar ahí, y cómo se marca, lo decide D-0.
- **Separa la memoria, no todo lo demás.** No separa el prompt del personaje, la pantalla ni lo que el dueño diga en voz alta.

### 7. Lectura filtrada

- El almacén local gana una lectura con filtros, además de «los últimos N»: por **rol**, por **periodo** (desde, hasta), **a partir de una entrada** (para el repaso) y por **origen** (lo que Shiro dijo por su cuenta), con límite y en un orden estable: por hora y, a igualdad, por orden de guardado.
- Los identificadores de esta lectura, y los de `source_ids`, son los de las entradas de la memoria: cada mensaje y cada respuesta tiene el suyo. No son el identificador del turno.
- Los apuntes tienen su propia lectura: los abiertos, y los que tocan hoy.
- Todo esto sale de SQLite y funciona con Letta apagado, como lo reciente desde P-10. Letta no gana filtros: el recuerdo por parecido sigue como está, uno por almacén, y sigue dependiendo de Letta.

### 8. Qué pasa con lo ya guardado

- **Queda privado, tal como está.** El archivo de hoy es el almacén privado y su agente de Letta, el privado. No se mueve ni se reescribe nada.
- **No se repasa hacia atrás.** Los apuntes empiezan con lo que se hable desde que se activen.
- El almacén público empieza vacío.

### 9. Ver, borrar y copiar

- **Ver.** La app enseña los apuntes abiertos, con su tipo y su fecha, en las pantallas de hoy. Dónde quedan en el rediseño está por decidir: RD-8 hoy solo prevé enseñar cuántos recuerdos hay.
- **Borrar uno.** Desde esa lista. Borra la fila; no toca los turnos de los que salió.
- **Vaciar la memoria** (`memory:clear`, todo o desde un momento) alcanza a los dos almacenes y a los apuntes **creados o cambiados** en ese periodo: si un apunte antiguo se tocó con algo de lo borrado, se borra entero. Un repaso en marcha se corta antes de borrar. En el privado, turnos y apuntes se borran en una sola operación; los recordatorios de ese periodo se siguen borrando como hoy. Solo se puede vaciar con el modo público quitado. El resto del contrato (el recuento por almacén, qué se dice si uno de los dos falla y cómo se repite) lo fija la enmienda del ADR 0017, en ME-4.
- Las copias de seguridad ya hechas conservan lo borrado, como ya avisa el ADR 0017.
- **Copiar.** `npm run backup` tiene que copiar también el archivo público. Su ensayo (`npm run backup:check`) y la restauración (`npm run backup:restore`) tienen que comprobar que cada ámbito lee lo suyo y no lo del otro. Va con ME-4.

### 10. Eventos

| Evento            | Sentido         | Contenido                  | Paso |
| ----------------- | --------------- | -------------------------- | ---- |
| `notes:reported`  | core → clientes | Los apuntes abiertos       | ME-2 |
| `notes:delete`    | cliente → core  | `id`                       | ME-2 |
| `turn:accepted`   | core → clientes | Gana `scope`               | ME-4 |
| `memory:snapshot` | core → clientes | Cada entrada lleva `scope` | ME-4 |

`notes:reported` sale al conectar un cliente y cuando cambia la lista; con el modo público puesto va vacío (§6). El modo de actividad usa `presence:set` y `presence:changed`, que ya define el ADR 0035 §7.

### 11. Qué queda fuera y con quién se reparte

El plan repartía este ADR con el post-plan «Ciclo de vida de los datos». Queda así:

- **Aquí:** tipos, ámbitos, lectura filtrada, lo ya guardado, y cómo alcanza el vaciado a lo nuevo.
- **En «Ciclo de vida de los datos»:** olvidar una sola cosa (un turno, un hecho, también dentro de Letta), la memoria por persona (varios usuarios, `clientId`) y la política de qué puede ir a un modelo de la nube.
- **En D-0:** quién más habla en el almacén público, qué herramientas puede tener un turno público y si un encargo puede decirse en directo.
- **En P-33, que escribirá el ADR 0031:** separar de verdad la memoria de las instrucciones.
- **Sin decidir:** herramientas para que el modelo abra o cierre un apunte en el momento (ver «Alternativas»), y apuntes sobre lo que pasa en público.

### 12. Enmiendas que anuncia

Cada una viaja en el PR del paso que la cumple.

| ADR                                                   | Qué cambia                                                                                                                 | Paso |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---- |
| [0017](0017-memoria-persistente-local-y-letta.md)     | El esquema pasa a la versión 2 (tabla `notes`) y el almacén local gana la lectura con filtros                              | ME-1 |
| [0017](0017-memoria-persistente-local-y-letta.md)     | Vaciar la memoria borra también apuntes                                                                                    | ME-2 |
| [0017](0017-memoria-persistente-local-y-letta.md)     | Hay un segundo almacén; el contrato del vaciado y la copia lo cubren                                                       | ME-4 |
| [0018](0018-letta-sdk-oficial-embeddings-ollama.md)   | Un segundo agente de Letta, para el almacén público                                                                        | ME-4 |
| [0036](0036-turnos-propios-e-iniciativa.md)           | §9: el tope de Shiro cubre también el repaso                                                                               | ME-2 |
| [0036](0036-turnos-propios-e-iniciativa.md)           | §3: la fila de la memoria son `date` y `topic`, y `internal` admite un apunte privado. §8: en qué nivel entran             | ME-3 |
| [0036](0036-turnos-propios-e-iniciativa.md)           | §6: los temas del bloque 2 que no pudieron decirse se guardan en la tabla de apuntes, no en pendientes                     | ME-3 |
| [0036](0036-turnos-propios-e-iniciativa.md)           | §1: el turno gana `scope`. §6: la regla 6 y la espera de los encargos en directo llegan con el modo                        | ME-4 |
| [0035](0035-avatar-eleccion-de-modelo-en-caliente.md) | El modo de actividad llega antes de AV-4, solo con su efecto en la memoria y en la iniciativa; el del avatar sigue en AV-4 | ME-4 |

### Qué viene del dueño y qué propone el agente

| Punto                         | Del dueño                                                                                   | Propuesta del agente                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Retomar temas y fechas        | Sí: su memoria es una de las fuentes de un turno suyo (2026-11-19)                          | Apuntes de dos tipos, con estado y día                                                         |
| Cómo se apunta                | —                                                                                           | Un repaso en las pausas; no en cada turno ni con herramientas                                  |
| Quién hace el repaso          | Ajustable; por ahora, la nube (2026-12-07)                                                  | Un ajuste, `reviewer` (`cloud`, `local`, `none`); con `cloud` se manda la conversación privada |
| Cuándo apunta y cuándo retoma | Apunta también con la iniciativa apagada; retomar, no (2026-12-07)                          | Retoma con `normal` y `high`; `reviewer: none` apaga el repaso                                 |
| Con qué frecuencia retoma     | Alrededor de una vez por hora, ajustable                                                    | No sube: un apunte ocupa el turno espontáneo que ya tocaba                                     |
| Confianza de un apunte        | —                                                                                           | `internal`, con tres condiciones (§5)                                                          |
| Memoria pública               | Separada; la interna lee la pública y no al revés                                           | Dos almacenes completos (SQLite y agente de Letta) y vistas que lo imponen por construcción    |
| Qué es «público»              | Directos, juegos y chats (2026-11-19). Ajustable; por ahora, solo «en directo» (2026-12-07) | Un ajuste con los modos de actividad que son públicos; los chats, cuando existan sus sentidos  |
| Modo de actividad             | Se adelanta a ME-4 (2026-12-07)                                                             | Solo su efecto en la memoria y en la iniciativa; el del avatar sigue en AV-4                   |
| Herramientas en público       | En directo, lo que él pida se hace sin pedir permiso (para D-0)                             | Ninguna hasta D-0                                                                              |
| Lo ya guardado                | —                                                                                           | Queda privado (ya propuesto en el plan). No se repasa hacia atrás                              |
| Retención                     | Se guarda todo; borrar es suyo                                                              | Los apuntes cerrados se quedan; caducar es cambiar de estado, no borrar                        |
| Ver y borrar apuntes          | —                                                                                           | Lista mínima en la app, con borrar uno                                                         |
| Vaciar la memoria             | Borra también la pública (2026-12-07)                                                       | El mismo periodo en las dos, y los apuntes creados o cambiados en él                           |
| Textos de terceros            | Contenido de terceros: modo limitado                                                        | No entran en ningún almacén hasta P-33                                                         |

### Lo que decidió el dueño (2026-12-07)

Al aceptar el ADR contestó a las cinco preguntas de la propuesta. Sus palabras van entre comillas.

1. **¿El repaso va con la iniciativa?** Se proponía que sí. «Debe apuntar mas no retomar»: el repaso apunta también con la iniciativa apagada, y la iniciativa regula solo que Shiro saque los apuntes. Cambia los §3 y §5. (La frase contesta a «sin iniciativa no se apunta nada»; así la leyó el agente.)
2. **¿Quién hace el repaso?** «Ajustable, por ahora nube.» Es el ajuste `reviewer` del §3, con `cloud` de partida.
3. **¿Qué cuenta como público?** «Ajustable, por ahora solo directo.» Un ajuste dice qué modos de actividad son públicos; de partida, solo «en directo». Cambia el §6.
4. **¿Se adelanta el modo de actividad a ME-4?** «Adelántalo.» Llega con ME-4 y no espera a AV-4.
5. **¿Vaciar la memoria borra también la pública?** «Sí.»

Una consecuencia de la primera respuesta: desde ME-2, y con los ajustes de partida, el repaso funciona aunque la iniciativa esté apagada, y en cada pausa manda la conversación privada al proveedor del modelo (§3). Se cambia con `reviewer: local` o `none`.

## Alternativas consideradas

### Sobre los tipos

- **Columnas de tipo, estado y fecha en cada turno.** Un tema abierto no es un turno: nace en uno y se cierra en otro. Habría que inventar un rol nuevo para guardarlo entre los turnos y filtrarlo en cada lectura (lo reciente, el historial de la app, Letta), y la tabla dejaría de ser el registro de lo que se dijo.
- **Que el modelo apunte con herramientas, como los recordatorios.** Un recordatorio lo pide el dueño; un tema abierto no lo pide nadie, y el modelo tendría que darse cuenta en el momento. Además solo los turnos de la nube tienen herramientas, y la charla de diario, que es donde nacen estos temas, la contesta el modelo local. Puede añadirse después como complemento.
- **Repasar tras cada turno.** Una llamada más por mensaje, y un tema no está abierto ni cerrado hasta que la conversación sigue.
- **No apuntar nada y preguntar a Letta «¿hay algo pendiente?».** La búsqueda por parecido encuentra textos que se parecen, no cosas abiertas: no sabe si algo ya se resolvió ni cuántas veces se sacó, y no entiende de fechas.
- **Usar la memoria propia de un agente de Letta.** Los ADR 0017 y 0018 decidieron no invocar el flujo de agente de Letta, y P-10 llevó a SQLite lo que tiene que funcionar con Letta apagado. Los apuntes son de eso.

### Sobre los ámbitos

- **Un solo almacén con una columna `scope`.** Es menos código. Se descarta porque la separación dependería de no olvidar nunca un filtro, en SQLite y en Letta, y un olvido aquí es decir algo privado en un directo. El dueño pidió una memoria «separada».
- **Una etiqueta más en el mismo agente de Letta.** El mismo problema, en la búsqueda por parecido.
- **Almacén público solo en SQLite, sin Letta.** Es el plan de reserva si dos agentes dan guerra: se pierde recordar por parecido directos antiguos, y nada más.
- **Que el ámbito lo dé el cliente** (una app «de directo»). El ámbito es quién está escuchando, no desde dónde se escribe.
- **Que el modelo decida qué es privado al contestar.** Es justo lo que no se puede dejar a un modelo.

## Consecuencias

### Positivas

- Shiro retoma temas y se acuerda de fechas sin hablar más a menudo que hoy.
- En directo, un descuido en una lectura no saca la memoria privada, y los demás caminos conocidos quedan cerrados antes de dar el control del modo.
- El dueño ve qué tiene apuntado Shiro y puede borrarlo.
- Los turnos no se tocan: lo ya guardado y sus copias siguen valiendo.
- Los apuntes, la lectura con filtros y lo reciente de los dos almacenes salen de SQLite: funcionan con Letta apagado.
- Contesta lo que el ADR 0036 dejó abierto.

### Negativas / Riesgos

- **El repaso manda conversación privada a la nube sin que haya un turno de la nube** (§3). Es un envío nuevo y ocurre también con la iniciativa apagada. El dueño lo aceptó así el 2026-12-07 («ajustable, por ahora nube»); se evita con `reviewer: local` o `none`.
- **Un apunte equivocado** (una fecha mal entendida) hace que Shiro diga algo falso por su cuenta. Lo frenan el juicio barato, que el turno puede callar y que el dueño ve y borra los apuntes. No se ha probado con un modelo de verdad.
- **Un recuerdo envenenado puede acabar en un apunte**, y un apunte entra después en turnos del dueño, que sí tienen herramientas. Es el riesgo que el ADR 0036 ya describe para cualquier recuerdo, con un camino más; las condiciones del §5 lo acotan y no lo cierran.
- **«Público» depende de que el dueño ponga el modo.** Si se le olvida, los turnos de un directo son privados y se dicen en voz alta. Si se lo deja puesto, Shiro parece no acordarse de nada. Que lo detecte sola es el puesto 6 del orden de trabajo.
- **Un directo sin herramientas hasta D-0**: en público, Shiro no puede ni poner un temporizador.
- **Separa la memoria, no todo lo demás** (§6).
- **Dos agentes de Letta sin probar**, y el doble de trabajo de embeddings cuando haya turnos públicos.
- **Vaciar los dos almacenes no es una sola operación**, y vaciar un periodo puede llevarse un apunte más antiguo.
- **El esquema 2 no lo abre una versión anterior de la app** (a propósito: ADR 0017).
- **Coste sin medir.** Una llamada por pausa de conversación, con hasta 40 entradas, también con la iniciativa apagada.
- **Cualquier programa del equipo que llegue al bus puede pedir y borrar apuntes**, como hoy puede leer el historial o vaciar la memoria. P-39 valida lo que entra por el bus y el token (P-40) dirá quién puede entrar; qué cliente puede ver o borrar apuntes cuando haya más de uno queda para el protocolo multicliente (P-38, que escribirá el ADR 0033).

### Neutrales

- La configuración gana un bloque para los apuntes (con quién hace el repaso), la ruta del almacén público y qué modos de actividad son públicos. Los números de este ADR van ahí y se afinan con el uso.
- La copia de seguridad tiene un archivo más.
- `IMemoryModule` gana una lectura opcional, como ya lo es la búsqueda por parecido.

## Notas de implementación

Un mapa de dónde tocar, por paso. Cada paso son varios PR pequeños.

- **ME-1 — base, sin cambio visible.** `packages/core/src/modules/memory/local-memory.ts`: versión 2 del esquema con la tabla `notes`, su migración probada sobre una base v1 y la lectura con filtros. `IMemoryModule` y `MemoryManager`: la lectura opcional. Enmienda del ADR 0017.
- **ME-2 — apuntar.** El almacén de apuntes y el repaso, en `packages/core-host/src/` junto a la iniciativa: usa la cola (para saber si está vacía), el contador de gasto y los módulos de modelo que ya existen. La marca en las respuestas de los turnos que usaron herramientas. Los apuntes en el contexto de los turnos del dueño (`pipeline/conversation-flow.ts`). Los eventos `notes:*`, la lista en la app y el vaciado. Enmiendas de los ADR 0017 y 0036 (§9). Fila en la tabla SEC-xx.
- **ME-3 — retomar.** `packages/core/src/types/turn.ts` (los tipos `date` y `topic`), `packages/core-host/src/initiative/` (disparos, juicio y turno propio) y el regulador. Enmienda del ADR 0036 (§3, §6 y §8).
- **ME-4 — memoria pública.** Segunda instancia de `MemoryManager` con la comprobación de que no comparte archivo ni agente, las dos vistas, `scope` en el turno, y el modo de actividad, con el ajuste de cuáles son públicos y todo lo que el §6 pide antes de dar su control. El contrato del vaciado, y la copia con su ensayo. Enmiendas de los ADR 0017, 0018, 0035 y 0036. Fila en la tabla SEC-xx.

## Referencias

- [Plan de mejora, vía de iniciativa](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos): bloque 2, pasos ME-0 a ME-4.
- [Propuesta: vida propia](../design/propuesta-vida-propia.md) y [propuesta: directos y juegos](../design/propuesta-directos-y-juegos.md).
- [ADR 0017](0017-memoria-persistente-local-y-letta.md) y [ADR 0018](0018-letta-sdk-oficial-embeddings-ollama.md): la memoria de hoy.
- [ADR 0036](0036-turnos-propios-e-iniciativa.md): turnos propios, disparos, regulador y gasto.
- [ADR 0035](0035-avatar-eleccion-de-modelo-en-caliente.md): el modo de actividad.
- [ADR 0022](0022-shiro-agentic-tools-fs-shell.md): herramientas y permisos.
- [Revisión de seguridad](../security-review-2026-07.md): tabla SEC-xx.

## Nota 2026-12-07 — ME-1 queda hecho

La base, sin cambio visible, en dos PR (#274 y #275). El detalle está en las dos notas de esa fecha del [ADR 0017](0017-memoria-persistente-local-y-letta.md).

- **Esquema 2** (§2): la tabla `notes` existe, y la migración deja antes la copia `memory.db.v1.bak` si la base guarda turnos. Nadie escribe ni lee apuntes todavía.
- **Lectura con filtros** (§7): `query` en el almacén local, en `IMemoryModule` (opcional) y en `MemoryManager`.

Lo que este ADR no fijaba y decidió el agente al implementarlo:

- **La tabla rechaza más de lo que el §2 enumera:** un texto de más de una línea, un día que no existe en el calendario y un `source_ids` que no es una lista JSON. Los límites de partida (50 apuntes, 200 caracteres, dos años) no van en la tabla: los aplica quien escribe, en ME-2.
- **Leer a partir de una entrada que ya no existe es un fallo con nombre**, no una lista vacía. El repaso (ME-2) tiene que guardar por dónde va de forma que vaciar la memoria lo reinicie.
- **Un fallo de lectura se dice:** `MemoryManager.query` no lo convierte en una lista vacía, a diferencia del historial reciente.
- **Los límites de un periodo se comparan como instantes**, no como texto.

Sin probar con la app real: son tests sobre SQLite en archivos temporales. La migración se ha probado con bases de prueba, no con la memoria real del dueño.

## Nota 2026-12-08 — ME-2 queda hecho

Shiro apunta. En nueve PR (#276 a #284): el almacén y la caducidad (§2), los eventos (§10), el repaso (§3), los apuntes en los turnos del dueño (§4) y la lista en la app con el borrado (§9). Las enmiendas que el §12 pedía a este paso están en la nota (3) del 2026-12-07 del [ADR 0017](0017-memoria-persistente-local-y-letta.md), en la del 2026-12-08 del [ADR 0036](0036-turnos-propios-e-iniciativa.md) y en la fila SEC-20 de la [revisión de seguridad](../security-review-2026-07.md).

Lo que este ADR no fijaba y decidió el agente al implementarlo:

**El almacén**

- **`NoteStore` vive en `packages/core`** y comparte la conexión de la memoria local, no en `core-host` como apuntaban las notas de implementación: así los cambios del repaso y su marca van en una sola operación, y vaciar la memoria borra turnos y apuntes juntos.
- **Los límites son constantes del código**, no ajustes: 50 apuntes abiertos, 200 caracteres, dos años vista y 20 mensajes de origen por apunte.
- **Una fecha se acepta desde dos días antes de hoy**, que es lo que dura abierta.
- **La caducidad no cuenta como cambio:** no mueve `updated_at`.
- **Una fecha anual guarda el día que se dijo**; a qué año toca se calcula al leerla.
- **«Se descarta si Shiro lo sacó dos veces»** (§2) queda para ME-3: hasta entonces nadie saca apuntes.
- **El recuento previo al vaciado cuenta solo turnos.** Los apuntes del periodo se borran igual; enseñar cuántos son queda para el contrato del vaciado de ME-4.
- **Si leer los apuntes falla**, se anuncia una lista vacía y queda en el log.

**El repaso**

- **El modelo no ve identificadores:** los mensajes y los apuntes le llegan con alias (`m1`, `n1`…) que el servidor traduce. Un cambio sobre un apunte que no existe se rechaza; un mensaje de origen que no existe se ignora.
- **Cada mensaje se corta a 1200 caracteres, y de cada respuesta se leen 12 cambios como mucho.**
- **La marca de «no se repasa»** es `metadata.unreviewable` en la respuesta de un turno que usó herramientas. Las respuestas anteriores no la llevan; no importa, porque el repaso empieza en la activación.
- **Un repaso por pausa**, salga como salga: lo que falla o no cupo se retoma en la pausa siguiente.
- **El tope de gasto solo se mira con el modelo de la nube.**
- **Un fallo al leer la memoria no cuenta** para los tres fallos: no hay lote al que atribuirlo.
- **El log lleva la clase del error y su código de estado, nunca su mensaje**, que puede citar la conversación.
- **Agotar el plazo no aborta la petición:** se deja acabar para anotar su gasto, y mientras siga viva no se lanza otra. Ni un turno ni un vaciado la abortan; apagar el servidor, sí.
- **Borrar un apunte desde la app corta la pasada en marcha**, que trabajaba con una lista que ya no vale.
- **La lista se anuncia también cuando caduca un apunte** al empezar una pasada que llega a leer mensajes.
- **El arranque devuelve el motor** (`review`) en su resultado, para que un test o una demostración den un tic sin esperar al reloj.

**Los turnos**

- **Cuáles cinco:** primero las fechas de los próximos 7 días y de los 2 anteriores (las que siguen abiertas); el resto, por importancia y después por el cambio más reciente.
- **El bloque lleva un rótulo** que pide tenerlos presentes y no sacarlos si no vienen a cuento.

**La app**

- **El cliente desconfía del anuncio** (`notes:reported`): si no trae una lista lo ignora, y de la lista se queda con lo que tiene forma de apunte abierto.
- **Orden de la lista:** primero las fechas, de la más próxima a la más lejana (una anual, por la próxima vez que cae); después los temas, el cambiado más recientemente primero. A igualdad, el orden del servidor.
- **Al borrar, el apunte sigue en la lista**, con su botón en «Borrando…», hasta que el servidor anuncia otra lista. Cualquier lista nueva lo devuelve a «Borrar».
- **La lista se conserva al reiniciar la conversación** en el cliente, como el nivel de iniciativa: el servidor solo la repite al conectar y cuando cambia.
- **La app no enseña todavía de qué mensajes salió cada apunte** (`source_ids`), aunque se guardan.

Límites conocidos:

- **El contador de fallos vive en memoria.** Si el servidor se reinicia, un lote que hace fallar al modelo empieza la cuenta de nuevo; con reinicios muy seguidos se reintentaría en cada arranque hasta que sus mensajes cumplan 7 días.
- **Al apagar, el repaso se corta sin esperar a que suelte.** Si había una petición al modelo en marcha, se aborta: lo que llevara gastado puede quedar sin anotar y puede salir un aviso en el log. No se pierde ningún apunte, porque nada se aplica después del corte.
- **Con el tope de gasto alcanzado, el servidor vuelve a mirar el tope en cada vuelta de cinco segundos** mientras quede algo por repasar, en vez de esperar al mes siguiente.
- **La app se entera de que un apunte caducó en el anuncio siguiente**, no en el momento: al conectar, al borrar uno, al vaciar la memoria o cuando un repaso llega a leer mensajes nuevos. Con la app abierta de un día para otro y sin hablar, un apunte caducado sigue en la lista hasta entonces. En los turnos no entra: ahí la caducidad se mira cada vez.
- **El repaso empieza a contar en su primera pasada, no al arrancar.** La primera vez que se activa, lo dicho antes de esa pasada queda sin repasar: son los cinco segundos del primer tic, o la primera conversación entera si el dueño habla antes de ese tic.
- **La calidad de lo que apunta está probada una vez**, con el modelo de la nube (`claude-sonnet-4-6`) y una conversación inventada de doce mensajes: apuntó las dos fechas y el tema, dejó fuera el relleno, y en la pausa siguiente cerró la fecha resuelta y corrigió el tema. No hay una evaluación con conversaciones reales, ni ninguna prueba con el modelo local.
- **Coste:** la primera pasada fueron unos 1 900 tokens de entrada y 230 de salida, y la segunda, 1 700 y 140. Una llena (40 mensajes de 1200 caracteres) rondaría los 14 000 de entrada.

Cómo se probó: los tests de cada pieza; un test del arranque que, con el repaso en la nube y en local, da un turno, espera la pausa y comprueba que el modelo que toca recibe una sola petición, que el apunte queda abierto y que se anuncia; y la app en el navegador contra el servidor de verdad con modelos de mentira, donde un mensaje acabó apuntado y a la vista en Setup → Apuntes sin recargar. **Sin probar con la app real del dueño.**

## Nota 2026-12-08 — ME-3 queda hecho

Shiro retoma. En seis PR (#286 a #291): los tipos `date` y `topic` y el regulador, el almacén (sacado, aplazado y descartado), la consulta de a qué apunte le toca, el turno propio con un apunte, el juicio y el intento, y el montaje en el arranque (§5). La enmienda que el §12 pedía a este paso está en la nota del 2026-12-08 «los disparos de la memoria» del [ADR 0036](0036-turnos-propios-e-iniciativa.md), y la fila SEC-19 de la [revisión de seguridad](../security-review-2026-07.md) recoge que un apunte abre turnos propios.

Lo que este ADR no fijaba y decidió el agente al implementarlo:

**A qué apunte le toca**

- **Los tres días entre dos veces que se saca un tema se cuentan en días del calendario; las 12 horas sin cambios, en horas.** Con el «no antes del» cumplido, las 12 horas no se miran.
- **Una fecha se saca dos veces como mucho cada vez que cae:** una en su día y otra después, como «¿cómo salió?». Si el día pasó sin ocasión, sale solo la segunda.
- **Sacar un apunte no cuenta como cambio:** no mueve `updated_at`, así que no retrasa ni la caducidad ni las 12 horas.
- **Un tema sacado dos veces que no cambió desde la última se descarta a los tres días de esa última vez** (cumple el «se descarta si Shiro lo sacó dos veces» del §2). Si el dueño contestó y el repaso no tocó el apunte, se descarta igual.

**Aplazar**

- **El aplazamiento no es una columna:** vive en la clave `notes_deferrals` de la tabla `meta` (apunte → primer día en que vuelve a mirarse), sin cambio de esquema. Al aplazar se olvidan los plazos vencidos y los de apuntes que ya no siguen abiertos.
- **Vaciar toda la memoria olvida los aplazamientos;** vaciar un periodo, no: los que queden huérfanos se limpian en el siguiente aplazamiento.
- **Un turno por un apunte que acaba callando aplaza el apunte un día**, como un «no» del juicio: el modelo ya dijo que no venía a cuento.

**El juicio**

- **Tres respuestas, no dos:** sí, no, o «no se pudo preguntar» (fallo, plazo agotado, otra consulta en marcha). **La tercera no cuenta como un «no» para el apunte:** no se aplaza, y la ocasión sigue como si no lo hubiera, sin preguntar otra vez. El saludo y la vuelta abren su turno de siempre; el silencio, que ya pedía juicio, no abre nada. Se aparta de la letra del ADR 0036 §5 («ante la duda o el fallo, no») porque, con `initiative.judge: local` y el modelo local apagado, un apunte pendiente se comería el saludo de cada día. **A revisar por el dueño.**
- **Tras un «sí» se vuelve a leer el apunte:** si el repaso lo cerró o el dueño lo borró mientras se esperaba, no se abre nada.
- **Tras el juicio se miran otra vez las reglas:** si el dueño habló o se puso a escribir entretanto, no se abre el turno. El apunte solo se aplaza si la respuesta fue «no».
- **Un intento con un apunte cuenta siempre como intento** para el intervalo, abra turno o no.

**El turno**

- **El disparo del turno es el del apunte** (`date` o `topic`, sentido `memory`), no el de la ocasión: es lo que viaja en `turn:accepted` y lo que se guarda con la entrada. El regulador tiene que admitir los dos.
- **El contexto lleva solo el apunte que motiva el turno** y qué se espera de él: avisar de una fecha que es hoy, sin darla por pasada; preguntar cómo salió una que ya pasó; o retomar un tema.
- **La entrada guardada no lleva el identificador del apunte.**
- **Al quedar sacado, el servidor anuncia la lista otra vez** (`notes:reported`).
- **Los avisos del log llevan el error y el identificador del apunte, nunca su texto.**

Límites conocidos:

- **Un «no» del juicio aplaza el apunte aunque el motivo sea el momento y no el apunte.** Con el modelo real, el juicio dijo que no a un tema cuando Shiro llevaba dos comentarios seguidos sin respuesta: el tema quedó para el día siguiente.
- Con un apunte al que le toca, el saludo y la vuelta esperan al juicio: hasta su plazo (30 segundos) si el modelo va lento. Con el de la nube tardó menos de un segundo.
- Si el dueño habla mientras se espera al juicio y la respuesta no es un «no», esa consulta se pierde y se repite en la siguiente ocasión.
- El log de depuración del juicio dice el tipo del apunte, no la ocasión, y marca igual un «no» que un juicio que no contestó.

Cómo se probó:

- Tests en cada pieza, y uno de integración que arranca el servidor entero con una fecha apuntada para hoy.
- De punta a punta en el navegador, con el servidor de verdad, modelos de mentira y cuatro apuntes sembrados: la fecha de hoy al abrir, la de ayer tras un silencio y las tres respuestas del juicio.
- Con el modelo real de la nube haciendo de juicio y de turno propio, sobre cuatro conversaciones y apuntes inventados: avisó de la fecha de hoy, preguntó por la de ayer, retomó un tema y, con un tema que el dueño ya había contado, el juicio dijo que no. De esa prueba salió un ajuste: sin decirle que de una fecha de hoy no se sabe si ya pasó, el modelo preguntaba «¿cómo fue?» por un examen de esa misma mañana.

**Sin probar con el modelo local como juez ni con la app y la memoria reales del dueño.**

## Nota 2026-12-08 — ME-4 queda hecho

La memoria pública, separada. En ocho PR (#293 a #300): los ámbitos, los modos de actividad y los ajustes del almacén público; las dos vistas de la memoria; la cola, que sella el ámbito de cada turno, y el modo guardado; el turno del dueño con la memoria de su ámbito; lo que Shiro deja de empezar con un modo puesto; el montaje en el arranque; el control en la app; y la copia (§6 a §10). Las enmiendas que el §12 pedía a este paso están en las notas del 2026-12-08 de los ADR [0017](0017-memoria-persistente-local-y-letta.md), [0018](0018-letta-sdk-oficial-embeddings-ollama.md), [0035](0035-avatar-eleccion-de-modelo-en-caliente.md) y [0036](0036-turnos-propios-e-iniciativa.md), y la [revisión de seguridad](../security-review-2026-07.md) lo recoge en su tabla SEC-xx.

Lo que este ADR no fijaba y decidió el agente al implementarlo:

**El modo y el ámbito**

- **El modo se guarda entre arranques y, ante la duda, es público.** Si lo guardado no se puede leer, el servidor arranca en modo público: es el lado que no enseña nada privado.
- **El ámbito lo sella la cola al aceptar el turno**, no el turno al empezar. Un turno aceptado en privado sigue siendo privado aunque el modo cambie mientras espera, y por eso se corta.
- **`presence:changed` dice el ámbito** (`scope`): un cliente no tiene que saber qué modos son públicos.
- **Un cambio de modo se anuncia cuando ha acabado de aplicarse.** Un anuncio pedido a medias, por un cliente que conecta mientras se cortan los turnos privados, no se manda: lo manda el propio cambio al acabar.
- **Poner un modo público corta sin plazo:** espera a que acaben de cortarse los turnos privados, tarde lo que tarde, y solo entonces lo confirma. Un repaso en marcha no se corta: lee y apunta solo en lo privado.
- **Un aviso del sistema sellado como privado que esperaba en la cola se cancela** al poner el modo público. **Un turno privado que esperaba** guarda solo el mensaje del dueño, en privado.
- **Un turno público sin la vista pública falla antes de tocar nada.**

**Lo que lee y guarda cada turno**

- **Lo público se rotula ` (en público)`** en el contexto de un turno privado.
- **Lo reciente de un turno privado son los últimos N entre los dos almacenes, por hora; a igual hora, lo privado va antes.** Lo parecido se pide a cada almacén por separado, y un almacén público vacío no se consulta.
- **«Hace cuánto» cuenta también los mensajes públicos del dueño** en un turno privado.
- **El repaso de los apuntes lee solo el almacén privado**, y la memoria de sesión de self-dev es siempre privada.

**Lo que Shiro empieza**

- **`gaming` calla lo espontáneo pero no retiene los recordatorios;** los retiene un modo público.
- **Un saludo que tocaba con un modo puesto se pierde:** no se guarda para cuando se quite.
- **Un turno de recordatorios cortado por el modo deja todos sus recordatorios pendientes.**
- **Un modo puesto y quitado entre dos vueltas del servidor cuenta como un corte del dueño.**

**Vaciar la memoria**

- **Con un modo público se rechaza también el recuento** (`memory:clear-preview`), no solo el borrado, y una ficha pedida antes deja de valer. Tras cortar el repaso se mira otra vez el modo.
- **Se borra primero el privado.** Si falla, el público no se toca; si falla el público con el privado ya borrado, `memory:cleared` lleva `incomplete: true`.

**El arranque y el historial**

- **El servidor no arranca si el almacén público no se puede abrir**, igual que si los dos comparten archivo o agente.
- **El historial se manda también vacío** al cambiar de ámbito y al conectar con un modo público: la app sustituye lo que enseñaba. Un historial que se estaba leyendo cuando cambió el ámbito no se manda.

**La app**

- **La app no corta nada por adelantado al pulsar:** no sabe qué modos son públicos y espera al anuncio del servidor. De un modo que no conoce respeta el ámbito.
- **Al pasar a público** vacía el chat, deja de enseñar los apuntes y calla la voz con `tts:cancel`, para todos los clientes. **Al volver a privado**, lo público sigue a la vista hasta que llega el historial privado, que ya lo incluye.
- **Un historial que no es del ámbito anunciado no se pinta.**

**La copia**

- Está en la nota del 2026-12-08 (2) del [ADR 0017](0017-memoria-persistente-local-y-letta.md): el manifiesto no sube de formato, sin archivo público la copia no es parcial, y restaurar una copia sin el público deja el público actual como está.

Límites conocidos:

- **Quitar un modo público no pide confirmación.** Quitarlo vuelve a enseñar la conversación privada: hacerlo sin querer en mitad de un directo la enseñaría. Queda propuesto al dueño.
- **Una voz de un turno privado que llegara después del anuncio público sonaría:** la app no sabe de qué ámbito es un audio. Hoy no pasa, porque el servidor acaba de cortar los turnos privados antes de anunciar.
- En privado, los mensajes que vienen del almacén público se ven en el chat como los demás, sin rótulo, y el diálogo de vaciar no dice cuántos turnos son públicos.
- Nadie pone el modo solo: detectar que el dueño juega o está en directo es otro paso.
- **Al actualizar**, el primer arranque crea el archivo público al lado del privado y, con Letta en marcha, un agente más (`shiro-memory-public`).

Cómo se probó:

- Tests en cada pieza, y de integración que arrancan el servidor entero con los dos almacenes.
- De punta a punta en el navegador, con el servidor de verdad y modelos de mentira que dicen qué llevan en su contexto: en privado el turno ve lo dicho antes y el apunte; en directo no lleva nada privado, el chat se vacía, el vaciado se rechaza y al recargar solo llega el historial público; al quitar el modo vuelve la conversación privada, y el turno lleva lo público rotulado. De esa prueba salió un arreglo: la app no enseñaba el rechazo del recuento.
- **Sin probar** con la app real del dueño, con Letta y sus dos agentes, con la voz, ni con una copia o una restauración de verdad.

## Nota 2026-12-09 — quitar un modo público pide confirmación

La nota de cierre de ME-4 dejó propuesto al dueño que quitar un modo público pidiera confirmación. El dueño la pidió ese mismo día y queda hecha.

- Con un modo público puesto, elegir otro modo en Setup → Modo de actividad abre una confirmación antes de pedírselo al servidor. El foco va a «Cancelar» y Escape la cierra, como al vaciar la memoria.
- **Es de la app, no del servidor.** El servidor sigue aceptando `presence:set` sin preguntar: la confirmación protege de un clic suelto, no de otro cliente.
- **Pregunta al salir de cualquier modo público, también si el nuevo lo es.** La app solo sabe el ámbito del modo puesto, no qué modos son públicos; por eso el texto habla en condicional («si el modo que pones no es público…»).
- La pregunta vale para el anuncio del servidor con el que se hizo y mientras hay conexión: si llega otro anuncio o la conexión se cae, se olvida y no vuelve sola.

Probado con tests de la sección y en el navegador, con el servidor de verdad y modelos de mentira. **Sin probar con la app real del dueño.**

## Nota 2026-12-10 — los sentidos son privados y no entran en un turno público (SE-1)

El §6 dejó dicho que cada sentido declararía si es público por naturaleza. El [ADR 0038](0038-sentidos-fuentes-de-hechos.md) §4 lo fija: **todos los sentidos del bloque 4 son privados**; los públicos (el chat de un directo, un canal de Discord) son de D-0. SE-1 lo cumple así:

- **Un camino más de los que el §6 cierra.** Lo que un sentido sabe (qué programa tiene delante el dueño, cuánto lleva sin tocar el equipo) va en los datos del momento de un turno, con la fecha y la hora. Un turno público no lo lleva.
- **Por construcción, como la vista de la memoria.** Quien monta un turno público no pide esas líneas: no es que las reciba y las quite.
- **Dónde entran.** En el turno del dueño, en el turno propio, en el de recordatorios y en la pregunta del juicio barato, y solo de los sentidos con `in_context: true` (ADR 0038 §9). Los tres últimos no se dan con un modo público puesto (este §6 y la regla 6 del ADR 0036 §6); aun así, quien les da las líneas no da ninguna mientras el modo público esté puesto.
- **Sin datos no hay línea.** Un sentido apagado no está entre los que el servidor consulta, y uno en `unknown` o en `failing` no añade nada. Uno que el servidor no sabe contar, tampoco: sus datos no se vuelcan tal cual.
