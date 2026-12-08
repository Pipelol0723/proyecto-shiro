import { describe, expect, it } from 'vitest';
import { NotesConfigError, parseNotesConfig } from '../../../../src/node.js';

describe('parseNotesConfig', () => {
  it('aplica los valores por defecto si falta el bloque', () => {
    expect(parseNotesConfig(undefined)).toStrictEqual({
      reviewer: 'cloud',
      review_after_minutes: 10,
      review_timeout_seconds: 60,
    });
  });

  it('acepta los ajustes de un bloque completo', () => {
    const config = { reviewer: 'local', review_after_minutes: 15, review_timeout_seconds: 35 };
    expect(parseNotesConfig(config)).toStrictEqual(config);
  });

  it('acepta desactivar el repaso', () => {
    expect(parseNotesConfig({ reviewer: 'none' }).reviewer).toBe('none');
  });

  it.each([
    [{ reveiwer: 'none' }, 'reveiwer'],
    [{ reviewer: 'nadie' }, 'reviewer'],
    [{ review_after_minutes: 0 }, 'review_after_minutes'],
    [{ review_timeout_seconds: -1 }, 'review_timeout_seconds'],
    [{ review_timeout_seconds: '60' }, 'review_timeout_seconds'],
    [null, '<raíz>'],
  ])('rechaza %j e indica la ruta %s', (config, path) => {
    const parse = () => parseNotesConfig(config);
    expect(parse).toThrow(NotesConfigError);
    expect(parse).toThrow(`config notes inválida — ${path}:`);
  });
});
