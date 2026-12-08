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
      kinds: { greeting: true, return: true, silence: false, date: true, topic: false },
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
    [{ min_interval_minutes: 0 }, 'min_interval_minutes'],
    [{ min_interval_minutes: -1 }, 'min_interval_minutes'],
    [{ monthly_cap_usd: -1 }, 'monthly_cap_usd'],
  ])('rechaza %j e indica la ruta %s', (config, path) => {
    const parse = () => parseInitiativeConfig(config);
    expect(parse).toThrow(InitiativeConfigError);
    expect(parse).toThrow(`${path}:`);
  });
});
