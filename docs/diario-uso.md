# Diario de uso

Lo que pasa al usar Shiro de verdad: qué falla, qué molesta y qué se echa de menos. Sirve para ordenar el trabajo con datos y no con suposiciones (P-21 del [plan de mejora](plan-mejora-2026-11.md)); se revisa al empezar la Fase 4, y de ahí salen las cinco fricciones principales.

Una entrada por sesión, corta. **Sin datos personales**: el repositorio es público, así que aquí va lo que hizo el programa, no lo que se habló.

## 2026-11-28 — primera sesión

**Cómo.** Cliente de desarrollo en el navegador (`npm run dev`), por voz y por texto. Unos 25 mensajes con pulsar para hablar. Modelo local y, para una herramienta, la nube.

**Qué falló o molestó.**

1. **El primer mensaje se quedó sin respuesta.** El aviso decía «No pude hablar con Ollama. Comprueba que está abierto», y Ollama estaba abierto. El modelo local no estaba cargado, el equipo tenía menos de 1 GB de memoria libre y cargar tardó más de los 60 s que espera el turno. Además, el clasificador del router corta a los 2 s y eso cancela la carga en Ollama, que vuelve a empezar. Una vez cargado, responde en menos de un segundo.
2. **Un mensaje dicho muy deprisa no se entendió.** Fue de transcripción, no de captura: no se perdió el principio ni el final.
3. **La orden de copia de seguridad no valía tal cual.** Las instrucciones eran para la app instalada (`-Installed`) y se usa el cliente de desarrollo. Y `<nombre>` se copió sin sustituir, porque no decían qué era.

**Qué funcionó.**

- Recordó un dato después de reiniciar el servidor.
- Con Letta parado siguió respondiendo, y al volver envió sola lo pendiente.
- Creó un archivo cuando se lo pidieron, con su permiso.
- El aviso de sin conexión y la reconexión, con el historial de vuelta.
- La voz se corta al mandar otro mensaje.
- Las emociones nuevas: eligió «sorprendida» una vez, y las voces suenan bien.
- La primera copia a otro equipo y el ensayo de restaurarla.

**Qué sale de aquí.**

- Calentar el modelo local al arrancar, que el clasificador no cancele una carga en curso y que el aviso distinga «tardó demasiado» de «no está abierto».
- `RESTORE.md` dice ya qué es `<nombre>`.
- Sin decidir: qué hacer cuando se habla deprisa (el modelo de Whisper es el pequeño).
