import { describe, expect, it } from 'vitest';
import { InitiativeConfigError, parseInitiativeConfig } from '../../../src/node.js';

describe('parseInitiativeConfig', () => {
  it('aplica los valores por defecto si falta el bloque', () => {
    expect(parseInitiativeConfig(undefined)).toStrictEqual({
      level: 'off',
      voice: 'cloud',
      judge: 'local',
      judge_timeout_seconds: 30,
      return_after_minutes: 30,
      greeting_after_minutes: 240,
      opinion_after_minutes: 10,
      break_after_minutes: 120,
      break_rest_minutes: 5,
      improve_after_failures: 3,
      kinds: {},
      monthly_cap_usd: 10,
    });
  });

  it('acepta un bloque completo', () => {
    const config = {
      level: 'high',
      voice: 'local',
      judge: 'cloud',
      judge_timeout_seconds: 15,
      return_after_minutes: 45,
      greeting_after_minutes: 180,
      opinion_after_minutes: 5,
      break_after_minutes: 90,
      break_rest_minutes: 10,
      improve_after_failures: 2,
      kinds: {
        greeting: true,
        return: true,
        silence: false,
        date: true,
        topic: false,
        opinion: true,
        break: false,
        improve: true,
      },
      min_interval_minutes: 45,
      monthly_cap_usd: 20,
    };
    expect(parseInitiativeConfig(config)).toEqual(config);
  });

  it('acepta saltarse el juicio barato', () => {
    expect(parseInitiativeConfig({ judge: 'none' }).judge).toBe('none');
  });

  it.each([
    [{ levle: 'low' }, 'levle'],
    [{ level: 'max' }, 'level'],
    [{ judge: 'barato' }, 'judge'],
    [{ judge_timeout_seconds: 0 }, 'judge_timeout_seconds'],
    [{ return_after_minutes: -1 }, 'return_after_minutes'],
    [{ greeting_after_minutes: 'mucho' }, 'greeting_after_minutes'],
    [{ kinds: { silense: true } }, 'kinds.silense'],
    [{ kinds: { silence: 'false' } }, 'kinds.silence'],
    // Un encargo no tiene interruptor: se dice en cualquier nivel.
    [{ kinds: { reminder: false } }, 'kinds.reminder'],
    [{ opinion_after_minutes: 0 }, 'opinion_after_minutes'],
    [{ break_after_minutes: -5 }, 'break_after_minutes'],
    [{ break_rest_minutes: 'poco' }, 'break_rest_minutes'],
    [{ improve_after_failures: 0 }, 'improve_after_failures'],
    [{ improve_after_failures: 2.5 }, 'improve_after_failures'],
    [{ kinds: { opinon: true } }, 'kinds.opinon'],
    [{ min_interval_minutes: 0 }, 'min_interval_minutes'],
    [{ min_interval_minutes: -1 }, 'min_interval_minutes'],
    [{ monthly_cap_usd: -1 }, 'monthly_cap_usd'],
  ])('rechaza %j e indica la ruta %s', (config, path) => {
    const parse = () => parseInitiativeConfig(config);
    expect(parse).toThrow(InitiativeConfigError);
    expect(parse).toThrow(`${path}:`);
  });
});
