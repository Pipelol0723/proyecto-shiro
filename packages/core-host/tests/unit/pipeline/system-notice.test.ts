/**
 * Avisos del sistema (ADR 0036 §1, paso IN-1): un texto que arma el código
 * pasa por la cola como un turno más, con origen `system` y sin modelo.
 *
 * Sin esperas fijas: el turno del dueño se deja en marcha con una promesa que
 * el test resuelve a mano.
 */

import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '@proyecto-shiro/core';
import type { EventMap, ITTSModule } from '@proyecto-shiro/core';
import { UsageLedger } from '@proyecto-shiro/core/node';
import { AudioCache } from '../../../src/audio/audio-cache.js';
import { createSystemNotice } from '../../../src/pipeline/system-notice.js';
import { createTurnQueue } from '../../../src/pipeline/turn-queue.js';
import { createUsageMeter } from '../../../src/usage/usage-meter.js';
import { deferred, makeLogger, type Deferred } from '../../helpers/pipeline-fakes.js';

/** Deja correr lo que ya esté listo para ejecutarse. */
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const audio = { audio: Buffer.from([1]), mimeType: 'audio/mpeg' };
const tts: ITTSModule = {
  id: 'tts:mock',
  synthesize: () => Promise.resolve({ ...audio, usage: { provider: 'paid', characters: 1000 } }),
};

function setup(audioCache?: AudioCache, onSave?: () => void, ledger?: UsageLedger) {
  const logger = makeLogger();
  const bus = new EventBus<EventMap>({ logger });
  const prices = { llm: {}, tts: { paid: { usd_per_1k_chars: 1 } } };
  const usage = ledger && createUsageMeter({ bus, ledger, logger, prices, capUsd: 5 });
  const log: string[] = [];
  const accepted: EventMap['turn:accepted'][] = [];
  const ended: EventMap['turn:ended'][] = [];
  const responded: EventMap['llm:responded'][] = [];
  const audios: EventMap['tts:audio'][] = [];
  const audioEnded: EventMap['tts:audio-ended'][] = [];
  bus.on('tts:audio-ended', (p) => {
    audioEnded.push(p);
  });
  bus.on('turn:accepted', (p) => {
    accepted.push(p);
    log.push(`accepted ${p.origin}`);
  });
  bus.on('llm:responded', (p) => {
    responded.push(p);
    log.push(`responded ${p.text}`);
  });
  bus.on('tts:audio', (p) => {
    audios.push(p);
  });
  bus.on('turn:ended', (p) => {
    ended.push(p);
    log.push(`ended ${p.origin} ${p.outcome}`);
  });
  const turns = createTurnQueue({ bus, logger: makeLogger() });
  const notice = createSystemNotice({
    bus,
    turns,
    tts,
    audioCache,
    userId: 'u1',
    simulationSpeed: 0,
    logger: makeLogger(),
    usage,
    onDelivered: (text) => {
      onSave?.();
      log.push(`saved ${text}`);
    },
  });
  /** Deja en marcha un turno del dueño hasta que se resuelva `gate`. */
  const ownerTurn = async (gate: Deferred): Promise<{ done: Promise<unknown> }> => {
    const done = turns.enqueue({
      turnId: 'owner',
      origin: 'user',
      userId: 'u1',
      run: async () => {
        log.push('run owner');
        await gate.promise;
        return 'replied';
      },
    });
    await vi.waitFor(() => {
      expect(log).toContain('run owner');
    });
    // En un objeto: devolver la promesa a secas haría esperar al turno.
    return { done };
  };
  return { turns, notice, log, accepted, ended, responded, audios, audioEnded, ownerTurn };
}

describe('aviso del sistema', () => {
  it('es un turno del sistema: se anuncia, se entrega sin modelo y acaba como contestado', async () => {
    const { notice, log, accepted, responded } = setup();

    await notice('Terminé la propuesta.', 'feliz');

    expect(log).toEqual([
      'accepted system',
      'responded Terminé la propuesta.',
      'saved Terminé la propuesta.',
      'ended system replied',
    ]);
    expect(responded).toEqual([
      {
        text: 'Terminé la propuesta.',
        emotion: 'feliz',
        userId: 'u1',
        latencyMs: 0,
        turnId: accepted[0]?.turnId,
        origin: 'system',
      },
    ]);
  });

  it('espera a que acabe el turno del dueño que está en marcha', async () => {
    const { notice, log, responded, ownerTurn } = setup();
    const gate = deferred();
    const owner = await ownerTurn(gate);

    const said = notice('Terminé.', 'neutral');
    await tick();
    expect(responded).toEqual([]);

    gate.resolve();
    await Promise.all([owner.done, said]);

    expect(log.indexOf('ended user replied')).toBeLessThan(log.indexOf('responded Terminé.'));
    expect(log.at(-1)).toBe('ended system replied');
  });

  it('la voz del aviso lleva su turnId y se anota en system', async ({ onTestFinished }) => {
    const cache = new AudioCache();
    const ledger = new UsageLedger({ dbPath: ':memory:' });
    onTestFinished(() => ledger.close());
    const { notice, accepted, audios } = setup(cache, undefined, ledger);

    await notice('Terminé.', 'neutral');

    expect(accepted).toHaveLength(1);
    expect(audios.map((audio) => audio.turnId)).toEqual([accepted[0]?.turnId]);
    expect(ledger.monthSummary().rows).toMatchObject([{ origin: 'system', kind: 'tts', usd: 1 }]);
    cache.stop();
  });

  it('si guardarlo falla, el aviso se dice igual, con su voz', async () => {
    const cache = new AudioCache();
    const { notice, ended, responded, audios } = setup(cache, () => {
      throw new Error('memoria caída');
    });

    await notice('Terminé.', 'neutral');

    expect(responded).toHaveLength(1);
    expect(audios).toHaveLength(1);
    expect(ended).toMatchObject([{ origin: 'system', outcome: 'replied' }]);
    cache.stop();
  });

  it('con la cola ya cerrada no se dice ni se guarda, y quien lo pidió no se queda esperando', async () => {
    const { turns, notice, log } = setup();
    turns.dispose();

    await notice('Terminé.', 'neutral');

    expect(log).toEqual([]);
  });

  it('cancelado mientras espera su sitio, ni se dice ni se guarda', async () => {
    const { turns, notice, log, accepted, ended, responded, ownerTurn } = setup();
    const gate = deferred();
    const owner = await ownerTurn(gate);

    const said = notice('Terminé.', 'neutral');
    await vi.waitFor(() => {
      expect(accepted).toHaveLength(2);
    });
    expect(turns.cancel(accepted[1]?.turnId ?? '')).toBe(true);
    gate.resolve();
    await Promise.all([owner.done, said]);

    expect(responded).toEqual([]);
    expect(log).not.toContain('saved Terminé.');
    expect(ended.at(-1)).toMatchObject({ origin: 'system', outcome: 'cancelled' });
  });
});

describe('aviso del sistema — cancelado (ADR 0036 §2)', () => {
  it('cancelado con el texto ya entregado, no saca la voz y acaba como cancelado', async () => {
    // Se cancela justo después de entregar el texto, antes de la voz.
    const ctx = setup(new AudioCache(), () => {
      ctx.turns.cancel(ctx.accepted[0]?.turnId ?? '');
    });

    await ctx.notice('Terminé la propuesta.', 'feliz');

    expect(ctx.responded).toHaveLength(1);
    expect(ctx.audios).toEqual([]);
    expect(ctx.ended).toMatchObject([{ origin: 'system', outcome: 'cancelled' }]);
  });
});

describe('aviso del sistema — el dueño manda un mensaje (ADR 0036 §1)', () => {
  it('con el texto del aviso ya entregado, su voz no sale y el aviso cuenta como dicho', async () => {
    // El mensaje llega justo después de entregar el texto, antes de la voz.
    const ctx = setup(new AudioCache(), () => {
      void ctx.turns.enqueue({
        turnId: 'owner',
        origin: 'user',
        userId: 'u1',
        run: () => Promise.resolve('replied'),
      });
    });

    await ctx.notice('Terminé la propuesta.', 'feliz');

    expect(ctx.responded).toHaveLength(1);
    expect(ctx.audios).toEqual([]);
    // Sin audio, el cliente deja de esperar la voz con este aviso.
    expect(ctx.audioEnded).toEqual([{ userId: 'u1', turnId: ctx.accepted[0]?.turnId }]);
    expect(ctx.ended[0]).toMatchObject({ origin: 'system', outcome: 'replied' });
  });
});
