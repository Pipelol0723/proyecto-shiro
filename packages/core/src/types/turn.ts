/**
 * El turno como unidad (ADR 0036 §1): quién lo abre y cómo acaba.
 */

/**
 * Quién abre un turno: el dueño con un mensaje (`user`), Shiro con un turno
 * propio (`shiro`), o el sistema con un texto que arma el código sin pasar por
 * el modelo (`system`), como el aviso de self-dev.
 */
export type TurnOrigin = 'user' | 'shiro' | 'system';

/**
 * Cómo acaba un turno: con respuesta (`replied`), en silencio porque Shiro
 * decidió callar (`silent`), con la frase de error (`failed`) o parado antes
 * de entregar nada (`cancelled`).
 */
export type TurnOutcome = 'replied' | 'silent' | 'failed' | 'cancelled';
