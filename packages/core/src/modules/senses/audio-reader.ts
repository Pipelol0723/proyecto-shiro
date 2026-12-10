/**
 * Lo que los sentidos de la música y de Discord leen del sistema (SE-3, ADR
 * 0038): qué programas tienen audio en marcha. De aquí no sale el sonido ni
 * el nombre de lo que suena.
 */

/** `output`: lo que suena por los altavoces. `input`: lo que entra por un micrófono. */
export type AudioFlow = 'output' | 'input';

/** Un programa que tiene ahora un flujo de audio en marcha. */
export interface AudioSession {
  /**
   * El ejecutable del programa (ruta o nombre).
   * Un texto vacío si el sistema no deja ver cuál es.
   */
  executable: string;
  /**
   * Solo en `output`: el nivel de lo que suena en este instante, de 0 a 1.
   * De un micrófono no se lee nunca.
   */
  level?: number;
}

/** Quien lee del sistema. Cada plataforma tiene el suyo; los tests, uno de mentira. */
export interface AudioReader {
  start(signal: AbortSignal): Promise<void>;
  /** Los programas con un flujo en marcha en esa dirección, ahora. */
  read(flow: AudioFlow, signal: AbortSignal): Promise<readonly AudioSession[]>;
  stop(): Promise<void>;
}
