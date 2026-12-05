import { describe, expect, it } from 'vitest';
import { InitiativeConfigError, parseInitiativeConfig } from '../../../src/node.js';

describe('parseInitiativeConfig', () => {
  it('aplica los valores por defecto si falta el bloque', () => {
    expect(parseInitiativeConfig(undefined)).toStrictEqual({
      level: 'off',
      voice: 'cloud',
      kinds: {},
      monthly_cap_usd: 10,
    });
  });

  it('acepta un bloque completo', () => {
    const config = {
      level: 'high',
      voice: 'local',
      kinds: { greeting: true, return: true, silence: false },
      min_interval_minutes: 45,
      monthly_cap_usd: 20,
    };
    expect(parseInitiativeConfig(config)).toEqual(config);
  });

  it.each([
    [{ levle: 'low' }, 'levle'],
    [{ level: 'max' }, 'level'],
    [{ kinds: { silense: true } }, 'kinds.silense'],
    [{ kinds: { silence: 'false' } }, 'kinds.silence'],
    [{ min_interval_minutes: 0 }, 'min_interval_minutes'],
    [{ min_interval_minutes: -1 }, 'min_interval_minutes'],
    [{ monthly_cap_usd: -1 }, 'monthly_cap_usd'],
  ])('rechaza %j e indica la ruta %s', (config, path) => {
    const parse = () => parseInitiativeConfig(config);
    expect(parse).toThrow(InitiativeConfigError);
    expect(parse).toThrow(`${path}:`);
  });
});
