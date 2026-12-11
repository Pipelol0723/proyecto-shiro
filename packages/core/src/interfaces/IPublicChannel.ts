/**
 * Contrato de un canal público (ADR 0039 §2): por donde entra y sale el chat
 * de un directo. Corre en el servidor, como los sentidos: lo que trae no pasa
 * por la entrada del WebSocket y ningún cliente puede suplantarlo.
 *
 * Solo abre conexiones hacia fuera, con el permiso más pequeño que sirva.
 *
 * D-1 trae la parte de leer, y sin texto: el canal se conecta y cuenta los
 * mensajes que llegan. La ventana con lo último que se dijo (`recent`) y
 * escribir con la cuenta de Shiro (`say`) llegan con D-2, junto al filtro.
 *
 * Un canal no conoce el bus, el modelo ni la memoria, y no abre turnos.
 */

import type { ChannelStatus } from '../types/live.js';

export interface IPublicChannel {
  /**
   * Su nombre en la configuración y en los eventos: `twitch`. Minúsculas,
   * cifras y guiones, empezando por una letra; 32 como mucho.
   */
  readonly id: string;
  /**
   * Conecta y se mantiene conectado hasta `stop`: si la conexión se corta,
   * vuelve a intentarlo él. Se resuelve cuando acaba el primer intento, haya
   * conectado o no: cómo va lo dice `status`, también mientras dura.
   *
   * - Llamarlo otra vez sin haber parado no abre nada más.
   * - Si la señal se aborta antes de que acabe ese primer intento, deshace lo
   *   que abrió, queda parado y falla. Después la señal ya no cuenta: solo
   *   `stop` lo para.
   * - `stop` durante el primer intento lo deja parado, y `start` se resuelve
   *   sin fallar.
   * - Tras un fallo, o tras parar, se le puede volver a llamar.
   */
  start(signal: AbortSignal): Promise<void>;
  /** Cómo va ahora. No lanza y no espera a nadie. */
  status(): ChannelStatus;
  /**
   * Lo para todo y vuelve a `idle`. Llamarlo dos veces, o sin haber
   * arrancado, no es un error.
   */
  stop(): Promise<void>;
}
