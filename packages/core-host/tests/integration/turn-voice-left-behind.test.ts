/**
 * La voz de un turno que el dueño dejó atrás (ADR 0036 §1, paso IN-1; cierra
 * la parte del servidor de R-080): si llega otro mensaje suyo antes de que la
 * voz salga, el texto se queda y la voz no se emite.
 *
 * Sin esperas fijas: los turnos se dejan en vuelo con promesas que el test
 * resuelve a mano.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '@proyecto-shiro/core';
import type { EventMap, ITTSModule, LoadedModules } from '@proyecto-shiro/core';
import { AudioCache } from '../../src/audio/audio-cache.js';
import { wireConversationFlow } from '../../src/pipeline/conversation-flow.js';
import {
  deferred,
  makeFakeLLM,
  makeFakeMemory,
  makeLogger,
  makeModules,
} from '../helpers/pipeline-fakes.js';

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

/** Una voz que contesta en el acto. */
const quickTts: ITTSModule = {
  id: 'tts:quick',
  synthesize: () => Promise.resolve({ audio: Buffer.from([1]), mimeType: 'audio/mpeg' }),
};

function setup(overrides: Partial<LoadedModules>) {
  const bus = new EventBus<EventMap>({ logger: makeLogger() });
  const memory = makeFakeMemory();
  const modules = makeModules({ memory, tts: quickTts, ...overrides });
  const responded: EventMap['llm:responded'][] = [];
  const accepted: EventMap['turn:accepted'][] = [];
  const ended: EventMap['turn:ended'][] = [];
  const audios: EventMap['tts:audio'][] = [];
  const audioEnded: EventMap['tts:audio-ended'][] = [];
  const measured: EventMap['turn:measured'][] = [];
  bus.on('turn:measured', (p) => {
    measured.push(p);
  });
  bus.on('llm:responded', (p) => {
    responded.push(p);
  });
  bus.on('turn:accepted', (p) => {
    accepted.push(p);
  });
  bus.on('turn:ended', (p) => {
    ended.push(p);
  });
  bus.on('tts:audio', (p) => {
    audios.push(p);
  });
  bus.on('tts:audio-ended', (p) => {
    audioEnded.push(p);
  });
  disposers.push(
    wireConversationFlow({
      bus,
      modules,
      systemPrompt: 'Eres Shiro.',
      logger: makeLogger(),
      simulationSpeed: 0,
      audioCache: new AudioCache(),
    }),
  );
  const say = (text: string): Promise<void> => bus.emit('user:message', { text, userId: 'u1' });
  const roles = (): string[] => memory.saved.map((entry) => entry.role);
  return { responded, accepted, ended, audios, audioEnded, measured, say, roles };
}

describe('la voz de un turno que el dueño dejó atrás', () => {
  it('si llega otro mensaje con el texto ya entregado, la voz del primero no sale y la del segundo sí', async () => {
    const synthesizing = deferred();
    const ttsGate = deferred();
    let calls = 0;
    const tts: ITTSModule = {
      id: 'tts:slow-first',
      synthesize: async () => {
        calls += 1;
        // Solo la primera voz tarda: la del turno que se queda atrás.
        if (calls === 1) {
          synthesizing.resolve();
          await ttsGate.promise;
        }
        return { audio: Buffer.from([1]), mimeType: 'audio/mpeg' };
      },
    };
    const ctx = setup({ tts });

    const first = ctx.say('uno');
    await synthesizing.promise;
    const second = ctx.say('dos');
    ttsGate.resolve();
    await Promise.all([first, second]);

    expect(ctx.responded).toHaveLength(2);
    expect(ctx.roles()).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(ctx.audios.map((audio) => audio.turnId)).toEqual([ctx.accepted[1]?.turnId]);
    // Sin audio, el cliente deja de esperar la voz del primero con este aviso.
    expect(ctx.audioEnded).toEqual([{ userId: 'u1', turnId: ctx.accepted[0]?.turnId }]);
    // El primero contestó: su texto se entregó.
    expect(ctx.ended.map((turn) => turn.outcome)).toEqual(['replied', 'replied']);
    // Sin voz no hay tiempo «hasta la voz»: solo se mide el segundo.
    expect(ctx.measured.map((turn) => turn.turnId)).toEqual([ctx.accepted[1]?.turnId]);
  });

  it('si llega mientras el modelo piensa, el texto del primero se entrega y su voz no sale', async () => {
    const thinking = deferred();
    const llmGate = deferred();
    let calls = 0;
    const llmLocal = makeFakeLLM('llm:local-fake', {
      hold: async () => {
        calls += 1;
        if (calls === 1) {
          thinking.resolve();
          await llmGate.promise;
        }
      },
    });
    const ctx = setup({ llmLocal });

    const first = ctx.say('uno');
    await thinking.promise;
    const second = ctx.say('dos');
    llmGate.resolve();
    await Promise.all([first, second]);

    expect(ctx.responded).toHaveLength(2);
    expect(ctx.audios.map((audio) => audio.turnId)).toEqual([ctx.accepted[1]?.turnId]);
    expect(ctx.audioEnded).toEqual([{ userId: 'u1', turnId: ctx.accepted[0]?.turnId }]);
    expect(ctx.ended.map((turn) => turn.outcome)).toEqual(['replied', 'replied']);
    expect(ctx.measured.map((turn) => turn.turnId)).toEqual([ctx.accepted[1]?.turnId]);
  });

  it('de tres mensajes seguidos solo la respuesta al último sale con voz', async () => {
    const thinking = deferred();
    const llmGate = deferred();
    let calls = 0;
    const llmLocal = makeFakeLLM('llm:local-fake', {
      hold: async () => {
        calls += 1;
        if (calls === 1) {
          thinking.resolve();
          await llmGate.promise;
        }
      },
    });
    const ctx = setup({ llmLocal });

    const first = ctx.say('uno');
    await thinking.promise;
    // Los dos llegan con el primero en marcha. El segundo empieza con el
    // tercero ya esperando: también queda atrás.
    const second = ctx.say('dos');
    const third = ctx.say('tres');
    llmGate.resolve();
    await Promise.all([first, second, third]);

    expect(ctx.responded).toHaveLength(3);
    expect(ctx.audios.map((audio) => audio.turnId)).toEqual([ctx.accepted[2]?.turnId]);
    expect(ctx.audioEnded).toEqual([
      { userId: 'u1', turnId: ctx.accepted[0]?.turnId },
      { userId: 'u1', turnId: ctx.accepted[1]?.turnId },
    ]);
    expect(ctx.ended.map((turn) => turn.outcome)).toEqual(['replied', 'replied', 'replied']);
  });

  it('si el modelo falla con otro mensaje ya esperando, el turno acaba como fallido y se oye la voz del segundo', async () => {
    const thinking = deferred();
    const llmGate = deferred();
    let calls = 0;
    const llmLocal = makeFakeLLM('llm:local-fake', {
      hold: async () => {
        calls += 1;
        if (calls === 1) {
          thinking.resolve();
          await llmGate.promise;
          throw new Error('modelo caído');
        }
      },
    });
    const ctx = setup({ llmLocal });

    const first = ctx.say('uno');
    await thinking.promise;
    const second = ctx.say('dos');
    llmGate.resolve();
    await Promise.all([first, second]);

    expect(ctx.responded.map((reply) => reply.turnId)).toEqual([ctx.accepted[1]?.turnId]);
    expect(ctx.audios.map((audio) => audio.turnId)).toEqual([ctx.accepted[1]?.turnId]);
    // Nadie esperaba oír nada del primero: no hay voz que dar por terminada.
    expect(ctx.audioEnded).toEqual([]);
    expect(ctx.ended.map((turn) => turn.outcome)).toEqual(['failed', 'replied']);
  });

  it('un turno al que no le sigue ningún mensaje saca su voz', async () => {
    const ctx = setup({});

    await ctx.say('uno');
    await ctx.say('dos');

    expect(ctx.audios.map((audio) => audio.turnId)).toEqual(
      ctx.accepted.map((turn) => turn.turnId),
    );
    expect(ctx.audioEnded).toEqual([]);
    expect(ctx.measured).toHaveLength(2);
  });
});
