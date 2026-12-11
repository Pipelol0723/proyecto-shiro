# ADR 0038: Sentidos — fuentes de hechos de fuera de la app

- **Status**: Accepted (SE-1 y SE-3 implementados; faltan SE-4 y SE-5)
- **Fecha**: 2026-12-09
- **Decidido por**: Pipelol0723

> **Estado (2026-12-09):** el dueño aceptó la decisión el 2026-12-09, con las cinco propuestas que traía como preguntas tal como estaban: van en «Lo que decidió el dueño». **Sin implementar**: la cumplen los pasos SE-1, SE-3, SE-4 y SE-5 de la [vía de iniciativa](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos) del plan de mejora, cuyo bloque 4, «sentidos externos y avisos», sigue por aprobar. La propuesta la escribió un agente ese mismo día a partir de lo que el dueño decidió el 2026-11-19 y de los ADR 0036 y 0037. La tabla «Qué viene del dueño y qué propone el agente» separa lo uno de lo otro; lo que propuso el agente quedó aceptado con el ADR.

## Contexto

Shiro ya habla por su cuenta ([ADR 0036](0036-turnos-propios-e-iniciativa.md)) y recuerda con forma ([ADR 0037](0037-memoria-con-tipos-y-ambitos.md)), pero solo percibe tres cosas: el reloj, lo que pasa dentro de su propia app y su memoria. No sabe qué tiene delante el dueño, si de verdad está en la silla, si suena música ni si está en una llamada. El dueño pidió que esas fuentes lleguen por fases, «para no sobrecargar ni el trabajo ni el equipo», y que añadir una sea fácil.

El ADR 0036 §3 ya dijo qué es un sentido (una fuente de hechos: cuenta lo que pasa y nada más) y dejó para este ADR el contrato de los de fuera de la app. Tres cosas lo condicionan:

- **El bus no sabe quién emite.** Lo que manda un cliente se reinyecta en el bus, y un manejador solo recibe el contenido del evento. Cualquier programa del equipo que se conecte puede emitir cualquier evento hasta que existan P-39 y P-40. Un sentido que contara sus hechos por el bus se podría suplantar.
- **Lo de fuera trae texto de otros.** El título de una canción, el de una ventana o el asunto de un correo los escribió otra persona. Hoy lo que entra en el contexto se mezcla con las instrucciones (lo cierra P-33), y el ADR 0036 no deja que nada `third-party` abra un turno hasta IN-7.
- **El equipo va justo y la app no siempre es la ventana de Tauri.** Todo corre en un portátil con 4 GB de memoria de vídeo, y la app se usa también con el servidor de desarrollo y un navegador. Un sentido que viviera en la ventana de Tauri no funcionaría ahí.

Además, el [ADR 0022](0022-shiro-agentic-tools-fs-shell.md) dejó fuera de su primera versión las integraciones de red («HTTP arbitrario», «MQTT / IoT / dispositivos») y el control del equipo, cada una «con su propio ADR futuro». La música, Discord y el correo rozan la primera.

**Lo que no sabemos:** cuánto cuesta en este equipo mirar cada pocos segundos qué programa está delante, y si lo que aporta cada sentido compensa lo que cuenta del dueño al proveedor del modelo. Lo primero se mide en SE-1; lo segundo lo decide el dueño, sentido a sentido.

## Decisión

**Un sentido de fuera de la app es un módulo del servidor que cuenta hechos de una lista cerrada que él mismo declara. El servidor le pregunta cada cierto tiempo, guarda solo la última respuesta y la usa para cuatro cosas: callar, saber si el dueño está, dar contexto a un turno y motivar un disparo, siempre con las reglas del ADR 0036. Todos vienen apagados, ninguno actúa sobre nada, y ningún texto escrito por otros entra por un sentido hasta IN-7.**

### 1. Qué es y dónde corre

- **Es un módulo del core**, con su interfaz `ISense` en `packages/core/src/interfaces/`, registrado en el arranque del servidor junto a los demás. No ocupa una ranura con un único activo, como la voz o el dictado: puede haber varios encendidos a la vez, uno por fuente (`computer`, el equipo; `music`; `discord`; `mail`).
- **Corre en el core-host, nunca en un cliente.** Así sus hechos no pasan por la entrada del WebSocket y ningún cliente puede suplantarlos; funciona igual con el servidor de desarrollo que con el binario; y las credenciales ya viven ahí.
- **No amplía los permisos de Tauri.** Lo que haga falta leer del equipo lo lee el core-host. SE-1 esperaba a P-22 solo para ampliar esos permisos; como ya no los amplía, deja de esperarlo y trae sus propios tests de contrato (Notas de implementación).
- **Los tres sentidos de dentro no cambian.** El reloj, la app y la memoria siguen en el módulo de iniciativa: no tienen ciclo de vida ni ajustes de fuente. El tipo `TriggerSense` gana un valor por cada sentido nuevo.
- **No es un dispositivo.** `IDeviceModule` es el contrato de la casa (luces, sensores, motores) y sigue sin implementaciones. Cómo un dispositivo se vuelve fuente de hechos lo decide SE-5 en su propio ADR.

### 2. El contrato

```ts
interface ISense {
  readonly id: string; // 'computer', 'music'…
  readonly source: 'local' | 'network'; // de dónde lee; fija sus límites (§7)
  readonly scope: 'private' | 'public'; // §4
  readonly facts: SenseFactsSpec; // la lista cerrada de lo que puede contar
  start(signal: AbortSignal): Promise<void>; // abre lo que necesite
  read(signal: AbortSignal): Promise<SenseFacts>; // todo lo que sabe ahora
  stop(): Promise<void>;
}
```

- **`facts` declara cada dato**: su nombre y su tipo (`boolean`, `number` o `enum` con sus valores; `text` queda reservado, §3). `SenseFacts` es un objeto con un valor por cada dato declarado.
- **El servidor pregunta; el sentido no avisa.** El servidor llama a `read` con la cadencia del §7, le pone un tiempo límite con la señal y compara la respuesta con la anterior. Así los límites los impone el servidor una sola vez y no dependen de que cada sentido los cumpla. Un sentido que recibe los cambios de un proceso auxiliar guarda el último y lo devuelve en `read`.
- **Lo que no encaja se tira.** Una respuesta con un dato sin declarar, de otro tipo o con un valor fuera de su lista cuenta como una lectura fallida.
- **Tres estados** por sentido: `ok` (la última lectura fue buena), `unknown` (todavía no hay ninguna) y `failing` (la última falló). Solo con `ok` hay datos.
- **Un sentido no conoce** el bus, el modelo, la memoria ni a los demás sentidos. No abre turnos, no llama herramientas y no emite eventos.
- **`stop` lo para todo**: procesos y conexiones. Después de `stop` no queda nada vivo.

Añadir un sentido es escribir un archivo que cumpla este contrato, registrarlo, darle su bloque de ajustes (§9) y, si motiva disparos, añadir sus filas a la tabla del ADR 0036 §3.

### 3. De fiar o no

**La confianza no se declara: sale del tipo del dato.**

| Tipo del dato                                          | `trust`       | Ejemplos                                                     |
| ------------------------------------------------------ | ------------- | ------------------------------------------------------------ |
| `boolean`, `number` o `enum` de una lista cerrada      | `internal`    | Si suena música, cuánto hace que no toca el equipo, la clase |
| `text`: algo que escribió otra persona u otro programa | `third-party` | El título de una canción, el de una ventana, un asunto       |

- **Sustituye a la regla provisional del ADR 0036 §3**, por la que un sentido sin `trust` contaba como `third-party`. Un sentido ya no puede equivocarse al etiquetarse: si el dato es texto, es de terceros.
- **Ningún sentido de fuera da hechos `owner`.** Eso queda para lo que el dueño pide de forma expresa.
- **Hasta IN-7 no hay datos `text`.** El servidor no arranca con un sentido que declare uno. Así ningún texto escrito por otros entra por esta vía en un modelo, en el bus, en la memoria ni en el registro, y no hay filtro que se pueda olvidar. La música dice si suena, no qué suena. Cuando exista IN-7 (y con él P-33), valdrán sus reglas.
- **El nombre de un programa lo pone el dueño, no el programa.** El sentido del equipo lee el ejecutable que está delante y lo busca en una tabla de la configuración, que le da el nombre que se dice («Visual Studio Code») y una clase de lista cerrada (trabajo, juego, llamada, vídeo, otro). El repositorio trae una tabla de partida y el dueño la amplía. Un programa que no está en la tabla es «otro programa», sin nombre. Para el contrato es un `enum` cuyos valores son los de esa tabla. El ejecutable en bruto y el título de la ventana no salen del sentido.
- **Un dato `internal` no puede llevar instrucciones, pero sí puede ser falso.** Un programa puede llamarse como otro, y un servicio de fuera puede dar un número que no es. Por eso **un hecho nunca da permisos**: decide qué se dice o qué se calla, no lo que un turno puede hacer.

### 4. Ámbito

- **Cada sentido declara su ámbito** (`scope`): `private` (habla del equipo o de la vida del dueño) o `public` (nace en un sitio público).
- **Todos los sentidos del bloque 4 son privados.** Los públicos por naturaleza (el chat de un directo, un canal de Discord) son de D-0; este ADR solo reserva el campo que el ADR 0037 §6 le pedía.
- **Lo de un sentido privado nunca entra en un turno público.** Como en el ADR 0037, por construcción y no por filtro: quien monta el contexto de un turno público no recibe los sentidos.

### 5. Para qué se usa un hecho

El servidor tiene un objeto con el último estado de cada sentido, y quien lo necesita se lo pregunta directamente, igual que hoy pregunta a la presencia si hay alguien delante. **No se lee del bus**, por lo dicho en el contexto. Cuatro usos, de menos a más riesgo:

1. **Callar.** Razones nuevas para no empezar algo espontáneo (ADR 0036 §6): que el dueño esté en una llamada, o que lleve un rato sin tocar el equipo.
2. **Presencia.** El equipo dice si el dueño está activo, y eso completa el «delante» del módulo de presencia, que sigue siendo uno solo (ADR 0035 y ADR 0036 §4). La señal de la ventana (`presence:reported`) sigue llegando por el bus y un cliente la puede falsear (SEC-19); la del equipo, no. Cómo se combinan es de SE-1.
3. **Contexto.** Una línea al final del contexto del turno, junto a la fecha y la hora, con lo que los sentidos saben en ese momento. Solo en turnos privados y solo de los sentidos que lo permiten (§9).
4. **Disparos.** Un hecho puede ser el motivo de un disparo espontáneo. Cada tipo nuevo añade su fila a la tabla del ADR 0036 §3, tiene su interruptor en `initiative.kinds` y dice si pasa por el juicio barato. El motivo entra en el contexto del turno propio, así que solo motivan disparos los sentidos que lo permiten (§9).

Reglas comunes:

- **Tener sentidos no hace que Shiro hable más a menudo.** Sus disparos son espontáneos: valen el regulador, el intervalo entre intentos, el no insistir y el tope de gasto.
- **Un sentido no abre un turno, no llama herramientas y no escribe en la memoria.** Decide el módulo de iniciativa.
- **Pasar sola a «jugando» o a «en directo» no es de este ADR.** El sentido da la señal; usarla para cambiar el modo de actividad es de DJ-0, con su enmienda del ADR 0035.
- Cada sentido dice en su paso cuáles de los cuatro usos enciende.

### 6. Estado, no historial

- **Solo se guarda la última lectura** de cada sentido, en memoria. No hay tabla ni historial, y se pierde al reiniciar. Los datos no se escriben en el registro salvo en el nivel de depuración.
- **Una lectura fallida borra la anterior.** El estado pasa a `failing` y sus datos dejan de valer: no se sigue usando un dato viejo.
- **Sin datos, Shiro no calla ni da al dueño por ausente.** Con un sentido en `unknown` o `failing`, todo sigue como si ese sentido no existiera. Es la regla del ADR 0036 §4: una señal perdida no puede dejarla muda.
- **Lo que Shiro diga sí queda.** Si contesta «veo que sigues con el editor», esa frase se guarda en la memoria privada como cualquier otra respuesta suya, y el repaso de apuntes del ADR 0037 puede leerla.

### 7. Límites de frecuencia y de recursos

Los aplica el servidor, que es quien llama a `read`:

- **Cada cuánto pregunta.** Como muy seguido, cada 5 segundos a un sentido `local` y cada 60 a uno `network`. Los ajustes de cada sentido pueden espaciarlo, no acortarlo. Nunca hay dos lecturas del mismo sentido a la vez.
- **Cambios, no flujos.** Solo hay novedad cuando una lectura difiere de la anterior: como mucho, una por lectura. Un disparo que nazca de un cambio pide además que el cambio dure, y cuánto lo dice su fila en la tabla de disparos: saltar entre ventanas no hace hablar a Shiro.
- **Fallos.** Cada lectura tiene un tiempo límite de 10 segundos. Tras un fallo, el servidor espera el doble cada vez, partiendo de la cadencia del sentido y hasta 15 minutos; la primera lectura buena lo devuelve a `ok` y a su cadencia. La app lo enseña. Un fallo de un sentido no para el servidor ni un turno.
- **Coste.** Un sentido no llama a ningún modelo ni usa la tarjeta gráfica. Arranca como mucho un proceso auxiliar, con argumentos fijos, y lo para al pararse. Cada sentido mide en su PR lo que cuesta con la app en reposo; por encima de 50 MB de memoria o del 1 % de un núcleo de media hace falta el sí del dueño.
- **Dinero.** Ningún sentido usa un servicio de pago sin el sí del dueño.

### 8. Red: qué abre del ADR 0022 y qué no

| Lo que el ADR 0022 dejó fuera        | Este ADR                                                                                                                                      |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP arbitrario (APIs externas)      | **Abre una parte:** un sentido puede leer de un servicio con nombre. No es una herramienta: el modelo no elige ni la dirección ni la petición |
| MQTT, IoT y dispositivos             | No. La casa (SE-5) pide su propio ADR                                                                                                         |
| Control del equipo (ratón y teclado) | No. Un sentido tampoco lee lo que hay en la pantalla, lo que se teclea, el portapapeles, el sonido del micrófono ni la imagen de la cámara    |
| Recordar una aprobación              | No lo toca                                                                                                                                    |

Un sentido que sale a la red cumple cuatro reglas:

- **Primero lo local.** Si el dato se puede leer en el propio equipo (si suena algo, por el control de medios del sistema), no se va a la red. Cada paso dice cuál de las dos vías usa y por qué.
- **Solo hacia fuera.** Peticiones HTTPS a los servidores que el código del sentido lleva escritos. No abre ningún puerto para recibir avisos de fuera: la regla de escuchar solo en el propio equipo (ADR 0027) no cambia.
- **Solo leer.** Pide al servicio el permiso más pequeño que sirva. Actuar sobre él (pausar la música, escribir en un canal) sería una herramienta: es de IN-8 y pide su propia decisión.
- **Credenciales.** No viajan por el bus, no se escriben en el registro y no llegan al modelo. Cómo se da de alta una cuenta (algunos servicios piden recibir la respuesta en un puerto del propio equipo, abierto solo ese momento y solo en `127.0.0.1`) y dónde se guarda una credencial que caduca y se renueva lo decide el paso del primer sentido que la necesite: hoy `secrets.env` solo lleva tres claves fijas.

### 9. Configuración

```yaml
senses:
  computer:
    enabled: false # todos vienen apagados
    in_context: true # false: solo para callar y para la presencia
    every_seconds: 5 # opcional; nunca por debajo del mínimo del §7
    # …y los ajustes propios del sentido
```

- **Un bloque `senses:` en la raíz** de `config/modules.config.yaml`, validado entero al arrancar, como `initiative`: una clave que no existe o un sentido sin registrar detienen el servidor.
- **Encender un sentido es aceptar lo que cuenta.** Con `in_context: true`, sus datos pueden entrar en el contexto de un turno, en la pregunta del juicio barato y en el motivo de un disparo; si contesta el modelo de la nube, salen hacia su proveedor. Con `false` no llegan a ningún modelo: solo sirven para callar y para la presencia, y ese sentido no motiva disparos.
- **Se encienden solo en el archivo** mientras el bus no tenga token (P-40). Un evento para encenderlos dejaría que cualquier programa del equipo activara, por ejemplo, el del correo.
- **La app enseña, sin poder cambiarlo,** qué sentidos están encendidos y cómo va cada uno (§10).

### 10. Eventos

| Evento          | Sentido         | Contenido                                                                      | Cuándo                                    |
| --------------- | --------------- | ------------------------------------------------------------------------------ | ----------------------------------------- |
| `sense:changed` | core → clientes | El sentido, su estado (`ok`, `unknown`, `failing`) y, si es `local`, sus datos | Al cambiar y cuando un cliente se conecta |

- **Es solo para enseñarlo.** Nada del servidor lo escucha, así que uno falso solo cambia lo que pinta una pantalla. Queda anotado para la fila de la tabla SEC que estrene SE-1.
- **Los datos de un sentido `network` no viajan** hasta que el bus tenga token (P-40): solo su estado. Hasta entonces cualquier programa del propio equipo puede conectarse y leer el bus. Lo de un sentido `local` (qué programa está delante, si suena algo) ya lo puede mirar por su cuenta; lo que viene de una cuenta de fuera, no.
- **Con un modo público puesto, ninguno lleva datos.** Es la regla del ADR 0037 §6 para lo que el servidor manda a la app: la ventana puede estar saliendo en un directo.

### 11. Qué queda fuera

- Cada sentido concreto (SE-1, SE-3, SE-4 y SE-5), con cómo lee SE-1 el programa que está delante.
- Los avisos por importancia y sus canales (SE-2 y SE-6).
- Las reglas del contenido de terceros (IN-7) y separar datos de instrucciones (P-33).
- Los sentidos públicos y el chat de un directo (D-0).
- Detectar sola que el dueño juega o emite (DJ-0), y los juegos como fuente, que van con los directos.
- Actuar sobre un servicio de fuera (IN-8).
- Encender sentidos desde la app y su aspecto definitivo (después de P-40 y con el rediseño).

### 12. Enmiendas que anuncia

Cada una viaja como nota fechada en el PR del paso que la cumple.

| ADR                                                                                                 | Qué cambia                                                                                                                                                                                                | Paso                      |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| [0036](0036-turnos-propios-e-iniciativa.md)                                                         | §3: un sentido de fuera no «emite sus eventos tipados», sino que el servidor le pregunta (§2), y la confianza sale del tipo del dato; §6: razones nuevas para callar; la tabla de disparos gana sus filas | SE-1                      |
| [0036](0036-turnos-propios-e-iniciativa.md) y [0035](0035-avatar-eleccion-de-modelo-en-caliente.md) | La presencia gana «activo en el equipo»                                                                                                                                                                   | SE-1                      |
| [0037](0037-memoria-con-tipos-y-ambitos.md)                                                         | §6: los sentidos del bloque 4 son privados; los públicos, de D-0                                                                                                                                          | SE-1                      |
| [0022](0022-shiro-agentic-tools-fs-shell.md)                                                        | Un sentido puede leer de un servicio de red; el HTTP como herramienta sigue cerrado                                                                                                                       | El primer sentido con red |

Con el ADR aceptado, el plan de mejora quita a SE-1 su dependencia de P-22.

### Qué viene del dueño y qué propone el agente

| Punto                     | Del dueño (2026-11-19)                                                           | Propuesta del agente                                                                                |
| ------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Fuentes de fuera          | Su ordenador, juegos, domótica, cámaras, correo, Spotify, Discord «y lo que use» | Un módulo por fuente con un contrato común                                                          |
| Añadir una fuente         | Tiene que ser fácil                                                              | Un archivo, su registro, su bloque de ajustes y sus filas en la tabla                               |
| Sin sobrecargar el equipo | Por fases                                                                        | El servidor pregunta con una cadencia mínima; coste medido en cada PR y un tope (§7)                |
| Contenido de terceros     | Vuelve al modo limitado                                                          | Ningún texto de fuera hasta IN-7; la confianza sale del tipo del dato                               |
| Orden de los sentidos     | Sin preferencia                                                                  | Equipo, avisos, música y Discord, correo y casa (ya en el plan)                                     |
| Dónde corre               | —                                                                                | En el servidor, no en la ventana; sin ampliar los permisos de Tauri                                 |
| Qué ve el modelo          | —                                                                                | Lo que el sentido encendido permita con `in_context`; el nombre de programa, de una tabla del dueño |
| Qué se guarda             | —                                                                                | La última lectura, en memoria; ningún historial propio                                              |
| Red                       | —                                                                                | Solo leer, solo hacia fuera y primero lo local                                                      |
| Quién los enciende        | —                                                                                | El dueño, en el archivo, hasta que el bus tenga token                                               |

### Lo que decidió el dueño (2026-12-09)

La propuesta traía cinco preguntas, cada una con una respuesta propuesta. Al aceptar el ADR las dejó como estaban («Sí, acéptalo»):

1. **Lo que cuenta un sentido encendido puede leerlo el modelo de la nube.** `in_context: false` deja un sentido solo en las reglas. Lo que Shiro conteste citándolo queda en su memoria privada.
2. **El nombre del programa:** Shiro dice solo los de una tabla del dueño; el resto es «otro programa».
3. **El texto de fuera** (qué canción suena) no existe hasta IN-7 y P-33; hasta entonces la música solo dice si suena.
4. **Encender un sentido:** solo en el archivo, hasta que el bus tenga token.
5. **El sentido del equipo corre en el servidor**, con lo que SE-1 deja de pedir P-22.

## Alternativas consideradas

- **El sentido en la ventana (un plugin de Tauri en Rust).** Sus hechos llegarían por el bus, donde cualquier cliente puede suplantarlos; no funcionaría con el servidor de desarrollo y un navegador; y ampliaría los permisos de Tauri, que P-22 quiere recortar.
- **Que cada sentido emita eventos y los módulos los escuchen**, como pide el ADR 0001 para todo lo demás y como preveía el ADR 0036 §3. Es lo natural, pero hasta que haya una lista cerrada de lo que un cliente puede mandar (P-39) no se sabe quién emite. Se podrá revisar cuando exista; mientras, quien necesita un hecho lo pregunta, como ya se hace con la presencia.
- **Que el sentido avise cuando quiera, en vez de que el servidor le pregunte.** Encaja mejor con una fuente que ya manda cambios, pero entonces la cadencia, el tiempo límite y la espera tras un fallo dependen de que cada sentido los cumpla. Preguntando, los pone el servidor una vez.
- **Que cada sentido declare su `trust`.** Un descuido etiquetaría texto de fuera como interno. Sacarlo del tipo hace que ese error no se pueda escribir.
- **Dejar entrar ya el texto de fuera como dato delimitado**, como el texto de un recordatorio. Aquel lo escribió el modelo a petición del dueño; el título de una canción lo escribió un desconocido, y sin P-33 el contexto no separa datos de instrucciones.
- **Una herramienta de red para el modelo**, para que Shiro pregunte ella misma qué suena. Abre lo que el ADR 0022 dejó cerrado, cuesta una vuelta de herramienta por cada mirada y pone al modelo a elegir direcciones.
- **Guardar un historial de hechos.** Permitiría decir «esta semana llevas veinte horas en el editor», pero es un diario de lo que hace el dueño. Nadie lo ha pedido; se revisa si aparece un caso concreto.
- **Un solo interruptor para todos, o ligarlos al nivel de iniciativa.** Lo que cuenta cada sentido es distinto: el correo no es lo mismo que saber si hay alguien en la silla.

## Consecuencias

### Positivas

- Lo que cuentan los sentidos no se puede falsear a través del bus.
- Añadir una fuente es mecánico y no toca el módulo de iniciativa más que para sus disparos.
- La frontera con el contenido de terceros queda en un solo sitio, el tipo del dato, y coincide con la del ADR 0036.
- Un sentido roto o lento se queda sin datos (`failing`) y nada más.
- SE-1 ya no espera a P-22.

### Negativas / Riesgos

- **Lo más vistoso tarda.** Comentar la canción que suena, o el correo, espera a IN-7 y P-33. Hasta entonces la música solo sirve para callar o para saber que suena.
- **Lo que un sentido cuenta sale del equipo** cuando contesta el modelo de la nube. Viene apagado y con un ajuste para que no llegue a ningún modelo, pero el valor de partida lo deja salir; así lo decidió el dueño.
- **Queda rastro en la memoria.** No hay historial de hechos, pero lo que Shiro diga de ellos se guarda como cualquier respuesta suya, y el repaso de apuntes (SEC-20) puede mandarlo al proveedor.
- **Se aparta del ADR 0001** en un punto: los hechos se preguntan a un objeto, no se escuchan en el bus. Es deuda hasta P-39.
- **La tabla de programas hay que mantenerla.** Con una tabla corta, casi todo será «otro programa».
- **Preguntar al equipo cada pocos segundos cuesta algo** en un portátil que ya va justo. El tope del §7 es una cifra sin medir.
- **Encender un sentido obliga a editar un archivo y reiniciar** hasta que el bus tenga token.

### Neutrales

- El bloque `senses:` se suma a los que ya tienen validación estricta propia en la raíz del archivo, `initiative` y `notes`.
- `IDeviceModule` sigue sin implementaciones.
- La app gana una vista de solo lectura; su sitio definitivo llega con el rediseño.

## Notas de implementación

- **Contrato y tipos:** `packages/core/src/interfaces/ISense.ts` y `packages/core/src/types/senses.ts`; el esquema de ajustes, junto al de `initiative`.
- **El objeto de estado:** en `packages/core-host/src/senses/`, cableado en `bootstrap.ts` como la presencia. Es quien llama a `read` y aplica la validación, la cadencia, el tiempo límite y la espera tras un fallo, una vez para todos.
- **Los cuatro usos:** las razones para callar, en `spontaneous-rules.ts`; la presencia, en `presence-tracker.ts`; la línea de contexto, donde hoy se añaden la fecha y la hora; los disparos, en `turn.ts` y `triggers.ts`.
- **Tests:** un sentido de mentira y una batería común que todo sentido tiene que pasar (lo que devuelve respeta su declaración, `read` obedece la señal y nada queda vivo tras `stop`).
- **SE-1** elige cómo leer el programa que está delante en Windows (un proceso auxiliar de larga vida o una biblioteca de llamadas nativas) midiendo las dos frente al tope del §7. Lee cuánto hace de la última pulsación o movimiento, nunca qué se pulsó. Trae sus tests de contrato: el proceso auxiliar se lanza con argumentos fijos, sin nada que venga de fuera, y ningún evento de un cliente cambia un hecho.

## Referencias

- [Plan de mejora, vía de iniciativa](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos): bloque 4, pasos SE-0 a SE-6.
- [Propuesta de vida propia](../design/propuesta-vida-propia.md) y [de directos y juegos](../design/propuesta-directos-y-juegos.md).
- [ADR 0001](0001-arquitectura-modular-event-driven.md): módulos y bus de eventos.
- [ADR 0022](0022-shiro-agentic-tools-fs-shell.md): herramientas y lo que dejó fuera.
- [ADR 0027](0027-autenticacion-token-bus-stt-multicliente.md): token, bind y `Origin`.
- [ADR 0035](0035-avatar-eleccion-de-modelo-en-caliente.md): presencia y modos de actividad.
- [ADR 0036](0036-turnos-propios-e-iniciativa.md): sentidos, disparos y cuándo calla.
- [ADR 0037](0037-memoria-con-tipos-y-ambitos.md): ámbitos privado y público.
- [Revisión de seguridad](../security-review-2026-07.md): filas SEC-01, SEC-17, SEC-19 y SEC-20.

## Nota 2026-12-10 — cómo lee el equipo en Windows (SE-1)

Las notas de implementación dejaron a SE-1 elegir entre un proceso auxiliar de larga vida y una biblioteca de llamadas nativas, midiendo las dos frente al tope del §7. **Se eligen las llamadas nativas, dentro del propio servidor, con [koffi](https://koffi.dev) (licencia MIT).** Es una decisión del agente, a revisar por el dueño.

| Opción                         | Memoria                          | Procesador por lectura | Procesos |
| ------------------------------ | -------------------------------- | ---------------------- | -------- |
| Proceso auxiliar de PowerShell | Unos 80 MB en un proceso aparte  | Sin medir              | Uno más  |
| Llamadas nativas con koffi     | Menos de 4 MB más en el servidor | Unos 0,06 ms           | Ninguno  |

- **El proceso auxiliar no cabe.** PowerShell abierto, sin hacer nada, ya pasa del tope de 50 MB del §7: haría falta el sí del dueño para algo que la otra opción da casi gratis.
- **Lo que cuesta la elegida.** Medido en el portátil de desarrollo, con dos mil lecturas seguidas y tres pasadas. Enlazar las llamadas tarda unos 25 ms, una sola vez. Cada lectura gasta unos 0,06 ms de procesador: a una cada cinco segundos, del orden del 0,001 % de un núcleo. La memoria del proceso no cambia de forma que se pueda medir (entre 2 MB menos y 4 MB más, según la pasada).
- **Qué le pregunta al sistema.** Cuál es la ventana de delante, de qué proceso es, la ruta de su ejecutable y cuándo fue la última pulsación o movimiento. Abre el proceso con el permiso mínimo, que no deja leer su memoria. No lee el título de la ventana ni lo que hay en ella, no sabe qué se pulsó y no instala ningún gancho de teclado. De la ruta, el sentido se queda con el nombre del ejecutable para buscarlo en la tabla del dueño (§3), y no sale de ahí.
- **Hay programas por los que el sistema no deja preguntar**, como los protegidos o los de otro usuario. Entonces el sentido dice que hay «otro programa» delante, sin nombre.
- **Las aplicaciones de la Tienda de Windows comparten ejecutable.** Su ventana es de `ApplicationFrameHost.exe`, no de la aplicación: en la tabla del dueño todas son el mismo programa.
- **Es una dependencia opcional y se carga tarde.** Va en `optionalDependencies` del servidor y se carga al arrancar el sentido, no al arrancar el servidor: con el sentido apagado, o fuera de Windows, no se toca. Si no está instalada, el sentido queda en `failing` y lo demás sigue.
- **Trae un binario por plataforma y un script de instalación**, que coloca el binario ya compilado. Es el mismo caso que `better-sqlite3`. En una plataforma sin binario, el script intentaría compilarlo; al ser opcional, si no puede, la instalación del proyecto sigue.
- **Sin proceso auxiliar, la regla de los «argumentos fijos» del §7 no tiene a qué aplicarse.** En su lugar: el lector no recibe nada de fuera (ni argumentos ni eventos) y lo que llama son constantes del código. Hay un test que lo fija.
- **En el binario empaquetado, el sentido del equipo no arranca.** El empaquetado no mete la librería dentro, así que ahí queda en `failing` y lo demás sigue. Comprobado con el primer paso del empaquetado, en una carpeta aparte; no con el binario entero. Que funcione también ahí queda pendiente.
- **Solo Windows.** En otro sistema el sentido no arranca.

## Nota 2026-12-10 — SE-1 queda hecho

El paso SE-1 trae el primer sentido, el del equipo, y con él lo común que este ADR pide a cualquier sentido. Viene apagado. Esta nota dice qué se cumple, qué queda sin encender y dónde están las decisiones que tomó el agente por el camino.

- **Lo común** (§2, §6, §7 y §9). El contrato (`ISense`), el bloque `senses:` validado entero al arrancar y el objeto del servidor que pregunta a cada sentido con su cadencia, guarda solo la última lectura y lo deja en `failing` si no arranca o deja de contestar. Ningún hecho viaja por el bus hacia dentro: quien lo necesita se lo pregunta a ese objeto.
- **El sentido del equipo** (§1 y §3). Corre en el servidor, solo en Windows. Dice qué programa hay delante, su clase y cuánto hace que no se toca el teclado ni el ratón. Cómo lee está en la nota anterior.
- **Tres de los cuatro usos del §5.** Callar (la razón `call`), la presencia («activo en el equipo») y el contexto de los turnos privados. El cuarto, motivar un disparo, no se enciende: la tabla de disparos del ADR 0036 no gana filas.
- **Privado por construcción** (§4). Lo que sabe no entra en un turno público ni viaja a la app con un modo público puesto.
- **La app lo enseña** (§10) en Setup → Sentidos, con `sense:changed`. No lo enciende ni lo apaga.
- **Lo que cuesta** (§7). Medido en el portátil de desarrollo con la cadencia de partida: el 0,05 % de un núcleo y 2 MB, frente a un tope del 1 % o 50 MB.
- **Lo que falta de este ADR** son los sentidos de SE-3 a SE-5. SE-2, los avisos por importancia, no es un sentido.
- **Las enmiendas del §12** que tocaban a SE-1 están como notas del 2026-12-10 en los ADR 0035, 0036 y 0037. La del ADR 0022 espera al primer sentido con red.
- **Con el binario instalado no funciona todavía.** El empaquetado no lleva la librería nativa: el sentido queda en `failing` y todo sigue como sin él. Funciona con `npm run dev`.
- **Decisiones del agente, a revisar por el dueño.** Están en las notas de los ADR 0036 y 0037, en la nota anterior de este y, reunidas, en el [plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos). La que más se nota: el saludo de vuelta y el descanso leen el «delante» nuevo, así que quien deja la ventana a la vista y se va recibe el saludo al volver a tocar el equipo.
- **Sin probar con la app real.** El lector se probó suelto en el portátil de desarrollo, y la sección de Setup, en el navegador con un sistema de mentira.

## Nota 2026-12-10 — cómo se leen la música y Discord (SE-3)

El plan llamaba a SE-3 «Sentidos «música» (Spotify) y «Discord» (si está en una llamada)». **Los dos se leen en el propio equipo, preguntando al audio de Windows: sin red, sin cuenta y sin credenciales.** Es lo que manda el §8 («primero lo local»), y hasta IN-7 de la música solo se puede decir si suena (§3). Es una decisión del agente, a revisar por el dueño.

| Opción                                    | Qué da                                                          | Qué pide                                                                                   |
| ----------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| La API web de Spotify                     | Si suena y qué canción, que es un texto que el §3 no admite     | Dar de alta una aplicación, una cuenta, una credencial que caduca y salir a la red         |
| El control de medios de Windows           | Si suena algo en un reproductor que se anuncie al sistema       | Llamadas asíncronas del sistema, más enrevesadas de hacer desde el servidor. No se probó   |
| La conexión local de Discord              | Si está en un canal de voz, y en cuál                           | Dar de alta una aplicación y un permiso que Discord tiene restringido                      |
| Un bot de Discord                         | Quién está en los canales de voz de un servidor                 | Un bot en cada servidor, red y credencial. No ve las llamadas privadas                     |
| **El audio de Windows** (la que se elige) | Qué programas suenan ahora y cuáles tienen un micrófono abierto | Nada nuevo: las mismas llamadas nativas del sentido del equipo, con la librería que ya hay |

- **Qué le pregunta al sistema.** De cada dispositivo de salida activo, qué programas están sonando y con qué nivel en ese instante, un número de 0 a 1. De cada micrófono, qué programas lo tienen abierto. Nada más: ni lo que suena, ni su título, ni lo que entra por el micrófono, ni su nivel. El §8 deja fuera «el sonido del micrófono»: esto no lo lee, solo mira quién lo tiene abierto.
- **La música.** Suena si un programa de la tabla del dueño (de partida, solo Spotify) pasa de un nivel mínimo. El sentido dice el nombre que el dueño le dio en la tabla, nunca el ejecutable. Mira un instante cada vez, así que da la música por parada solo tras medio minuto sin oírla: el silencio entre dos canciones no cuenta.
- **Un navegador en la tabla cuenta entero.** Lo que suena en un navegador es música solo si el dueño lo pone en la tabla, y entonces lo es cualquier sonido suyo, también un vídeo.
- **Discord.** Hay llamada si el programa de Discord, en cualquiera de sus cuatro ediciones, tiene un micrófono abierto. Dos límites: Discord abierto en un navegador no se ve, y la página de ajustes de voz de Discord también abre el micrófono y cuenta como llamada.
- **Cada sentido puede traer su cadencia de partida.** El §7 fija el mínimo de una fuente (5 segundos la local) y deja a los ajustes espaciarlo. Estos dos sentidos parten de 10 segundos en vez de 5, porque cada lectura suya cuesta más que la del equipo. El dueño puede bajarlos hasta el mínimo, no más.
- **Lo que cuesta** (§7). Medido en el portátil de desarrollo, sin música ni llamada, con trescientas lecturas seguidas de cada sentido: unos 9 ms por lectura, de ellos unos 7 de procesador. A una lectura cada diez segundos, menos del 0,1 % de un núcleo cada uno, frente al tope del 1 %. Tras seis mil lecturas seguidas la memoria del proceso no crece.
- **Sin dependencia nueva.** Son llamadas de COM hechas con koffi, la librería del sentido del equipo, dentro del propio servidor y sin proceso auxiliar. Todo lo que una lectura abre se suelta al acabar, falle o no.
- **Una lectura no se puede cortar.** Son llamadas que esperan al servicio de audio de Windows. Si ese servicio se cuelga, el servidor entero espera con ellas, porque el tiempo límite del §7 no alcanza a una llamada así. No se ha visto pasar. Sacar la lectura a otro hilo lo arreglaría, y queda sin hacer.
- **Sin probar con música ni con una llamada de verdad.** Mientras se medía no sonaba nada y no había ninguna llamada: lo probado en el equipo real es que las llamadas contestan y con qué forma. Que el nivel suba con música, y que Discord tenga el micrófono abierto durante toda una llamada, también silenciado, queda por ver con el uso.
- **Solo Windows, y todavía no con el binario instalado**, igual que el sentido del equipo.
- **La enmienda del ADR 0022 sigue esperando.** Ninguno de los dos sale a la red.

## Nota 2026-12-10 — para qué se usan la música y Discord (SE-3)

Los dos sentidos quedan registrados en el servidor, apagados, cada uno con su bloque en `senses:`. De los cuatro usos del §5:

| Uso       | La música                                           | Discord                                                                           |
| --------- | --------------------------------------------------- | --------------------------------------------------------------------------------- |
| Callar    | No                                                  | En una llamada Shiro no empieza a hablar por su cuenta, esté Discord delante o no |
| Presencia | No                                                  | En una llamada, no tocar el equipo no cuenta como haberse ido                     |
| Contexto  | «En el equipo del usuario suena música en Spotify.» | «El usuario está en una llamada de Discord.»                                      |
| Disparos  | No                                                  | No                                                                                |

- **Sin música o sin llamada no se le dice nada al modelo.** La línea entra en el contexto solo cuando hay algo que contar.
- **Callar y la presencia** siguen las reglas que ya tenía el sentido del equipo para una llamada delante. Lo que cambia está en la nota de hoy del [ADR 0036](0036-turnos-propios-e-iniciativa.md).
- **`in_context: false` quita la línea y deja lo demás.** En Discord, callar y la presencia. En la música, solo lo que enseña la app.
- **Privados los dos** (§4). Lo que saben no entra en un turno público ni viaja a la app con un modo público puesto.
- **La tabla de disparos no gana filas.** Un disparo propio («se acabó la música», «has colgado») sería una ocasión nueva, con su fila y su encargo, y nadie la ha pedido.
- **Con los dos sentidos encendidos, la tabla del equipo puede dejar de marcar Discord como llamada.** De partida lo marca, y por eso Discord delante hace callar a Shiro aunque solo se esté escribiendo. El sentido de Discord distingue: basta con poner Discord como `other` en la tabla del equipo. El archivo de configuración lo dice.
- **Decisiones del agente, a revisar por el dueño.** Los usos de la tabla de arriba, que no haya línea cuando no hay nada que contar, y Spotify como único reproductor de partida.

## Nota 2026-12-10 — SE-3 queda hecho

El paso SE-3 trae dos sentidos más, el de la música y el de Discord. Vienen apagados. Cómo leen y para qué se usan está en las dos notas anteriores; esta dice qué queda.

- **Hecho:** los dos sentidos en el núcleo, el lector de audio de Windows, su registro en el servidor con sus usos, y la app, que los enseña en Setup → Sentidos.
- **Lo que falta de este ADR** son los sentidos de SE-4 (el correo, que espera a IN-7) y de SE-5 (la casa, que pide su propio ADR).
- **Con el binario instalado no funcionan todavía**, igual que el del equipo. Funcionan con `npm run dev`.
- **Decisiones del agente, a revisar por el dueño.** Están en las dos notas anteriores, en la de hoy del [ADR 0036](0036-turnos-propios-e-iniciativa.md) y, reunidas, en el [plan de mejora](../plan-mejora-2026-11.md#vía-paralela-iniciativa-sentidos-vida-propia-y-directos).
- **Sin probar con la app real, ni con música ni con una llamada de verdad.** El lector se probó suelto en el portátil de desarrollo, sin nada sonando.

## Nota 2026-12-11 — el primer sentido público (D-1)

El [ADR 0039](0039-directos-shiro-en-publico.md) (§2 y §14) trae el primer sentido con ámbito `public`, el de OBS. Con él cambia lo que el §4 y el §10 decían de los sentidos públicos.

- **Los hechos de un sentido público entran en los turnos de los dos ámbitos,** igual que un turno privado lee la memoria pública. Lo de un sentido privado sigue sin entrar en un turno público.
- **Sigue siendo por construcción y no por filtro.** Quien monta un turno público no llama a la función que trae lo de todos los sentidos: pide otra, que solo da lo de los públicos.
- **`sense:changed` lleva los datos de un sentido público también con un modo público puesto.** Los de un sentido privado siguen viajando solo sin él.
- **`in_context: false` vale igual para un sentido público:** con él, sus hechos no llegan a ningún modelo.
- **La otra enmienda que anuncia el ADR 0039,** la del §8 (dónde vive una credencial que caduca), llega con el canal de Twitch, en otro PR de D-1.

## Nota 2026-12-11 — una credencial que caduca y un WebSocket hacia fuera (D-1)

Es la enmienda del §8 que anunciaba el [ADR 0039](0039-directos-shiro-en-publico.md) (§14). La trae el canal de Twitch, que no es un sentido pero sale a la red con las mismas cuatro reglas.

- **Una credencial que caduca vive en un archivo propio,** junto a `secrets.env`, que escribe el servidor: `twitch-tokens.json`. `secrets.env` sigue llevando solo claves fijas. El archivo no va al repositorio, al bus, al registro ni a la copia de seguridad.
- **El alta no abre ningún puerto.** Se hace en la terminal, con un código que el dueño confirma en su navegador (ADR 0039 §11): la salvedad del puerto abierto «solo ese momento» no hace falta todavía.
- **«Solo hacia fuera» incluye un WebSocket.** El chat de Twitch se lee por una conexión que abre el servidor y mantiene abierta, además de por peticiones HTTPS. Sigue sin abrirse ningún puerto para recibir avisos, y las direcciones son las que el código lleva escritas, salvo la que da Twitch cuando pide mudar la conexión, que solo vale si es `wss`, de `twitch.tv` y sin puerto ni credenciales.
