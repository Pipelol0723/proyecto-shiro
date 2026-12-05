import { afterEach, expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap, type TTSResponse } from '@proyecto-shiro/core';
import { UsageLedger } from '@proyecto-shiro/core/node';
import { createUsageMeter } from '../../../src/usage/usage-meter.js';
import { deferred } from '../../helpers/pipeline-fakes.js';

function setup() {
  const ledger = new UsageLedger({ dbPath: ':memory:', now: () => new Date(2026, 11, 1) });
  const logger = new Logger('error');
  // El medidor avisa con un logger hijo: se mira el método de la clase.
  const warn = vi.spyOn(Logger.prototype, 'warn');
  const bus = new EventBus<EventMap>({ logger });
  const reported = vi.fn();
  bus.on('usage:reported', reported);
  const meter = createUsageMeter({
    bus,
    ledger,
    logger,
    capUsd: 2,
    prices: {
      checked_on: '2026-12-01',
      llm: { priced: { input_usd_per_mtok: 1, output_usd_per_mtok: 2 } },
      tts: { paid: { usd_per_1k_chars: 1 } },
    },
  });
  return { ledger, meter, reported, warn };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const tokens = { provider: 'anthropic', model: 'priced', inputTokens: 1e6, outputTokens: 5e5 };
const audio = {
  audio: Buffer.alloc(0),
  mimeType: 'audio/mpeg',
  usage: { provider: 'paid', characters: 1000 },
};

it('avisa una vez por turno con gasto y alcanza el tope solo con gasto de Shiro', async ({
  onTestFinished,
}) => {
  const { ledger, meter, reported, warn } = setup();
  onTestFinished(() => ledger.close());
  expect(meter.capStatus()).toBe('under');
  const owner = meter.forTurn('user');
  owner.onLLM(tokens);
  await owner.finish();
  expect(meter.capStatus()).toBe('under');
  expect(reported).toHaveBeenLastCalledWith(expect.objectContaining({ capReached: false }));

  const shiro = meter.forTurn('shiro');
  shiro.onLLM(tokens);
  shiro.onLLM({ ...tokens, model: 'unknown' });
  shiro.onLLM({ ...tokens, model: 'unknown' });
  await shiro.finish();
  await shiro.finish();
  expect(reported).toHaveBeenCalledTimes(2);
  expect(reported).toHaveBeenLastCalledWith({
    month: '2026-12',
    usd: { user: 2, shiro: 2, system: 0 },
    capUsd: 2,
    capReached: true,
    unpricedCalls: 2,
    complete: true,
    pricesCheckedOn: '2026-12-01',
  });
  expect(warn.mock.calls).toEqual([[expect.stringMatching(/anthropic.*unknown/)]]);
  expect(meter.capStatus()).toBe('reached');
  shiro.onLLM(tokens);
  expect(meter.capStatus()).toBe('reached');
});

it('devuelve unknown si no puede leer el resumen y avisa una vez', ({ onTestFinished }) => {
  const { ledger, meter, warn } = setup();
  onTestFinished(() => ledger.close());
  ledger.close();
  expect(meter.capStatus()).toBe('unknown');
  expect(meter.capStatus()).toBe('unknown');
  expect(warn).toHaveBeenCalledTimes(1);
});

it('devuelve unknown con un resumen incompleto aunque la suma llegue al tope', ({
  onTestFinished,
}) => {
  const { ledger, meter, warn } = setup();
  onTestFinished(() => ledger.close());
  meter.forTurn('shiro').onLLM(tokens);
  vi.spyOn(ledger, 'monthSummary').mockReturnValue({ ...ledger.monthSummary(), complete: false });
  expect(meter.capStatus()).toBe('unknown');
  expect(meter.capStatus()).toBe('unknown');
  expect(warn).toHaveBeenCalledTimes(1);
});

it('anota la voz tardía y conserva tanto la promesa como el rechazo', async ({
  onTestFinished,
}) => {
  const { ledger, meter, reported, warn } = setup();
  onTestFinished(() => ledger.close());
  const turn = meter.forTurn('system');
  turn.onLLM({ ...tokens, provider: 'ollama' });
  const pending = deferred<TTSResponse>();
  const free = Promise.resolve({ ...audio, usage: { provider: 'system', characters: 1000 } });
  const synthesize = vi.fn().mockReturnValueOnce(free).mockReturnValueOnce(pending.promise);
  const tts = turn.meterTTS({ id: 'tts:mock', synthesize });
  await tts.synthesize({ text: 'hola' });
  expect(tts.synthesize({ text: 'hola' })).toBe(pending.promise);
  await turn.finish();
  pending.resolve(audio);
  await Promise.resolve();
  expect(reported).not.toHaveBeenCalled();
  const error = new Error('falló la voz');
  const rejected = Promise.reject(error);
  synthesize.mockReturnValueOnce(rejected);
  const result = tts.synthesize({ text: 'hola' });
  expect(result).toBe(rejected);
  await expect(result).rejects.toBe(error);
  expect(ledger.monthSummary().rows).toMatchObject([
    { origin: 'system', kind: 'llm', usd: 0 },
    { origin: 'system', kind: 'tts', usd: 1, calls: 1 },
    { origin: 'system', kind: 'tts', usd: 0, calls: 1 },
  ]);
  await meter.report();
  expect(reported).toHaveBeenCalledTimes(1);
  ledger.close();
  await expect(meter.report()).resolves.toBeUndefined();
  expect(reported).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledTimes(1);
});
