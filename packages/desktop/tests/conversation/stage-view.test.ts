/** Qué enseña el escenario según cómo está Shiro (RD-3): una sola cosa cada vez. */

import { describe, expect, it } from 'vitest';
import type { SystemHealthReport } from '@proyecto-shiro/core';
import { stageView, type StageInput } from '../../src/screens/Conversation/stage-view';

function health(whisper: 'ok' | 'down'): SystemHealthReport {
  return {
    services: { ollama: 'ok', letta: 'ok', whisper },
    secrets: { anthropic: true, elevenlabs: true, gemini: true },
    checkedAt: '2026-12-24T12:00:00.000Z',
  };
}

const READY: StageInput = {
  connected: true,
  wakeUp: { phase: 'awake', health: health('ok') },
  listening: false,
  finishing: false,
  speaking: false,
  thinking: false,
  unheard: false,
  hasHistory: true,
};
const DEAF = { wakeUp: { phase: 'awake', health: health('down') } } as const;
const LOST = { connected: false, wakeUp: { phase: 'lost', health: health('ok') } } as const;

describe('stageView', () => {
  it.each([
    ['en reposo', {}, 'idle', 'En reposo'],
    ['escuchando', { listening: true }, 'listening', 'Te escucho'],
    ['al soltar', { listening: true, finishing: true }, 'listening', 'Un momento'],
    ['pensando', { thinking: true }, 'thinking', 'Pensando'],
    ['hablando', { speaking: true }, 'speaking', 'Hablando'],
    [
      'al dictar mientras habla o piensa',
      { listening: true, speaking: true, thinking: true },
      'listening',
      'Te escucho',
    ],
    ['sin conexión', LOST, 'offline', 'Sin conexión'],
    [
      'antes del primer informe',
      { wakeUp: { phase: 'waking', health: null } },
      'waking',
      'Arrancando',
    ],
    [
      'si ya trabaja antes de ese informe',
      { thinking: true, wakeUp: { phase: 'waking', health: null } },
      'thinking',
      'Pensando',
    ],
  ] as const)('%s', (_, change, state, name) => {
    expect(stageView({ ...READY, ...change })).toMatchObject({ state, name });
  });

  it('mientras busca el servidor por primera vez, arranca; no dice que lo perdió', () => {
    const view = stageView({
      ...READY,
      connected: false,
      wakeUp: { phase: 'searching', health: null },
    });
    expect(view).toMatchObject({ state: 'waking', presence: 'waking', placeholder: 'Todavía no.' });
    expect(view.note).toBe('Dame un momento. Estoy despertando.');
  });

  it('si no aparece, dice que no lo encuentra', () => {
    const view = stageView({
      ...READY,
      connected: false,
      wakeUp: { phase: 'unreached', health: null },
    });
    expect(view).toMatchObject({ state: 'offline', presence: 'offline' });
    expect(view.note).toMatch(/^No encuentro mi servidor/);
  });

  it('si se pierde después, dice que perdió el contacto', () => {
    const view = stageView({ ...READY, ...LOST });
    expect(view.note).toBe('Perdí el contacto con mi servidor. Lo sigo intentando.');
    expect(view.placeholder).toBe('Ahora no puedo leerte.');
  });

  it('en un corte breve no cambia de estado, pero el campo ya dice que no puede leer', () => {
    expect(stageView({ ...READY, connected: false })).toMatchObject({
      state: 'idle',
      name: 'En reposo',
      placeholder: 'Ahora no puedo leerte.',
    });
  });

  it('sin mensajes invita a empezar', () => {
    expect(stageView({ ...READY, hasHistory: false }).note).toBe(
      'Aún no hemos hablado. Empieza tú.',
    );
    expect(stageView(READY).note).toBeUndefined();
  });

  it('si no se oyó nada, lo dice; con Whisper apagado no pide repetirlo, que no serviría', () => {
    expect(stageView({ ...READY, unheard: true }).note).toBe('No te he oído. Inténtalo otra vez.');
    expect(stageView({ ...READY, ...DEAF, unheard: true }).note).toBeUndefined();
  });

  it('sin Whisper no oye: lo sabe el orbe, y el campo no propone hablar', () => {
    expect(stageView({ ...READY, ...DEAF })).toMatchObject({
      state: 'idle',
      deaf: true,
      presence: 'deaf',
      placeholder: 'Escríbeme.',
    });
    expect(stageView(READY)).toMatchObject({
      deaf: false,
      presence: 'awake',
      placeholder: 'Escríbeme. O mantén Espacio y habla.',
    });
  });

  it('sin conexión no afirma nada del oído: el último informe ya no vale', () => {
    expect(
      stageView({ ...READY, connected: false, wakeUp: { phase: 'lost', health: health('down') } }),
    ).toMatchObject({
      deaf: false,
      presence: 'offline',
    });
  });
});
