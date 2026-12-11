import { describe, expect, it } from 'vitest';
import { LiveConfigError, parseLiveConfig } from '../../../src/node.js';

describe('parseLiveConfig', () => {
  it('sin bloque, o con todo comentado, todo viene apagado', () => {
    const off = { enabled: false, twitch: { enabled: false, channel: '' } };
    expect(parseLiveConfig(undefined)).toStrictEqual(off);
    expect(parseLiveConfig(null)).toStrictEqual(off);
    expect(parseLiveConfig({})).toStrictEqual(off);
    expect(parseLiveConfig({ twitch: null })).toStrictEqual(off);
  });

  it('lee la faceta encendida con su canal, en minúsculas y sin espacios', () => {
    const raw = { enabled: true, twitch: { enabled: true, channel: ' Un_Canal42 ' } };
    expect(parseLiveConfig(raw)).toStrictEqual({
      enabled: true,
      twitch: { enabled: true, channel: 'un_canal42' },
    });
  });

  it('deja el canal escrito aunque Twitch esté apagado', () => {
    expect(parseLiveConfig({ twitch: { channel: 'un_canal' } }).twitch).toStrictEqual({
      enabled: false,
      channel: 'un_canal',
    });
  });

  it.each([
    ['una clave que no existe', { enable: true }, 'enable'],
    ['una clave del ADR que aún no existe', { monthly_cap_usd: 10 }, 'monthly_cap_usd'],
    ['una clave de Twitch que no existe', { twitch: { chanel: 'x' } }, 'twitch.chanel'],
    ['Twitch encendido sin canal', { twitch: { enabled: true } }, 'twitch.channel: falta'],
    ['un canal con la dirección entera', { twitch: { channel: 'twitch.tv/x' } }, 'twitch.channel'],
    ['un canal con almohadilla', { twitch: { channel: '#canal' } }, 'twitch.channel'],
    ['un canal demasiado largo', { twitch: { channel: 'a'.repeat(26) } }, 'twitch.channel'],
    ['encendido que no es sí o no', { enabled: 'sí' }, 'enabled'],
    ['un bloque que no es un bloque', 'encendido', '<raíz>'],
  ])('rechaza %s', (_what, raw, where) => {
    expect(() => parseLiveConfig(raw)).toThrow(LiveConfigError);
    expect(() => parseLiveConfig(raw)).toThrow(where);
  });

  it('junta todos los problemas en un solo error', () => {
    const raw = { voice: 'cloud', twitch: { enabled: true, token: 'x' } };
    expect(() => parseLiveConfig(raw)).toThrow(/voice.*twitch\.token|twitch\.token.*voice/);
  });
});
