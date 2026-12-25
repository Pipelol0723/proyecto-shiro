/**
 * Qué enseña el escenario (RD-3). Función pura: de cómo está Shiro a un solo
 * estado con su nombre, su frase y el texto del campo.
 */

import type { OrbPresence } from '../../components/Orb';
import type { WakeUp } from '../../health/use-wake-up';

export interface StageInput {
  connected: boolean;
  wakeUp: WakeUp;
  listening: boolean;
  /** Ya se soltó el micro y falta la transcripción. */
  finishing: boolean;
  speaking: boolean;
  thinking: boolean;
  /** El último dictado llegó vacío o se cortó. */
  unheard: boolean;
  hasHistory: boolean;
}

export type StageState = 'waking' | 'offline' | 'listening' | 'speaking' | 'thinking' | 'idle';

export interface StageView {
  state: StageState;
  name: string;
  /** Lo que dice Shiro de ese estado, si dice algo. */
  note?: string;
  /** Whisper está apagado: no puede oír, pero sí leer. */
  deaf: boolean;
  presence: OrbPresence;
  placeholder: string;
}

const NAMES: Record<StageState, string> = {
  waking: 'Arrancando',
  offline: 'Sin conexión',
  listening: 'Te escucho',
  speaking: 'Hablando',
  thinking: 'Pensando',
  idle: 'En reposo',
};

function stateOf(input: StageInput): StageState {
  const { phase } = input.wakeUp;
  if (phase === 'searching') return 'waking';
  if (phase === 'unreached' || phase === 'lost') return 'offline';
  if (input.listening) return 'listening';
  if (input.speaking) return 'speaking';
  if (input.thinking) return 'thinking';
  return phase === 'waking' ? 'waking' : 'idle';
}

function noteOf(state: StageState, input: StageInput, deaf: boolean): string | undefined {
  if (state === 'waking') return 'Dame un momento. Estoy despertando.';
  if (state === 'offline') {
    return input.wakeUp.phase === 'unreached'
      ? 'No encuentro mi servidor. Comprueba que está en marcha; yo sigo buscando.'
      : 'Perdí el contacto con mi servidor. Lo sigo intentando.';
  }
  if (state !== 'idle') return undefined;
  if (input.unheard && !deaf) return 'No te he oído. Inténtalo otra vez.';
  return input.hasHistory ? undefined : 'Aún no hemos hablado. Empieza tú.';
}

function placeholderOf(state: StageState, connected: boolean, deaf: boolean): string {
  if (!connected) return state === 'waking' ? 'Todavía no.' : 'Ahora no puedo leerte.';
  if (state === 'listening') return 'Hablando…';
  return deaf ? 'Escríbeme.' : 'Escríbeme. O mantén Espacio y habla.';
}

export function stageView(input: StageInput): StageView {
  const state = stateOf(input);
  const deaf = input.connected && input.wakeUp.health?.services.whisper === 'down';
  const note = noteOf(state, input, deaf);
  let presence: OrbPresence = deaf ? 'deaf' : 'awake';
  if (state === 'waking' || state === 'offline') presence = state;
  return {
    state,
    name: state === 'listening' && input.finishing ? 'Un momento' : NAMES[state],
    ...(note === undefined ? {} : { note }),
    deaf,
    presence,
    placeholder: placeholderOf(state, input.connected, deaf),
  };
}
