import { describe, expect, it } from 'vitest';
import { NoticesConfigError, parseNoticesConfig } from '../../../src/node.js';

const DEFAULTS = { desktop: { enabled: true, min_importance: 'normal', show_text: true } };

describe('parseNoticesConfig', () => {
  it.each([undefined, null, {}, { desktop: null }, { desktop: {} }])(
    'aplica los valores de partida con el bloque en %j',
    (raw) => {
      expect(parseNoticesConfig(raw)).toStrictEqual(DEFAULTS);
    },
  );

  it('acepta un bloque completo', () => {
    const desktop = { enabled: false, min_importance: 'high', show_text: false };
    expect(parseNoticesConfig({ desktop })).toStrictEqual({ desktop });
  });

  it.each(['low', 'normal', 'high'])('acepta min_importance: %s', (min_importance) => {
    expect(parseNoticesConfig({ desktop: { min_importance } }).desktop.min_importance).toBe(
      min_importance,
    );
  });

  it.each([
    [{ mobile: {} }, 'mobile'],
    [{ desktop: { enable: false } }, 'desktop.enable'],
    [{ desktop: { min_importance: 'urgent' } }, 'desktop.min_importance'],
    [{ desktop: { show_text: 'no' } }, 'desktop.show_text'],
    [{ desktop: [] }, 'desktop'],
    [[], '<raíz>'],
    ['desktop', '<raíz>'],
  ])('rechaza %j y dice dónde está el problema', (raw, where) => {
    expect(() => parseNoticesConfig(raw)).toThrow(NoticesConfigError);
    expect(() => parseNoticesConfig(raw)).toThrow(`${where}: `);
  });

  it('junta todos los problemas en un solo error', () => {
    const raw = { desktop: { enable: false, show_text: 1 }, movil: {} };
    try {
      parseNoticesConfig(raw);
      expect.unreachable();
    } catch (err) {
      const { message } = err as Error;
      expect(message).toContain('config notices inválida');
      for (const where of ['desktop.enable', 'desktop.show_text', 'movil']) {
        expect(message).toContain(where);
      }
    }
  });
});
