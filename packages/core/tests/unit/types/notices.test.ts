import { describe, expect, it } from 'vitest';
import {
  NOTICE_TEXT_MAX,
  clipNoticeText,
  isNoticeChannel,
  isNoticeImportance,
  noticeImportanceReaches,
} from '../../../src/index.js';

describe('la importancia de un aviso', () => {
  it.each(['low', 'normal', 'high'])('conoce %s', (value) => {
    expect(isNoticeImportance(value)).toBe(true);
  });

  it.each(['urgent', '', 2, null, undefined, ['high']])('no conoce %j', (value) => {
    expect(isNoticeImportance(value)).toBe(false);
  });

  it.each([
    ['low', 'low', true],
    ['low', 'normal', false],
    ['low', 'high', false],
    ['normal', 'low', true],
    ['normal', 'normal', true],
    ['normal', 'high', false],
    ['high', 'low', true],
    ['high', 'normal', true],
    ['high', 'high', true],
  ] as const)('%s frente a un mínimo de %s: %s', (importance, min, reaches) => {
    expect(noticeImportanceReaches(importance, min)).toBe(reaches);
  });
});

describe('las vías de un aviso', () => {
  it('conoce la notificación del sistema', () => {
    expect(isNoticeChannel('desktop')).toBe(true);
  });

  it.each(['mobile', 'overlay', '', null, 1])('no conoce %j', (value) => {
    expect(isNoticeChannel(value)).toBe(false);
  });
});

describe('clipNoticeText', () => {
  it('deja como está un texto corto de una línea', () => {
    expect(clipNoticeText('Son las ocho: toca la pastilla.')).toBe(
      'Son las ocho: toca la pastilla.',
    );
  });

  it('lo deja en una línea y sin caracteres de control', () => {
    expect(clipNoticeText('  Uno\n\ndos\t\u0007tres\u0085cuatro  ')).toBe('Uno dos tres cuatro');
  });

  it.each(['', '   ', '\n\t', '\u200B', ' \u200B\u200E\u2060 ', '\uFEFF'])(
    'deja vacío un texto sin nada que se vea (%j)',
    (text) => {
      expect(clipNoticeText(text)).toBe('');
    },
  );

  it('conserva un emoji compuesto, que lleva un carácter que no se ve', () => {
    expect(clipNoticeText('Riega 👩\u200D🌾 las plantas')).toBe('Riega 👩\u200D🌾 las plantas');
  });

  it('recorta por caracteres y lo marca con puntos suspensivos', () => {
    const clipped = clipNoticeText('a'.repeat(NOTICE_TEXT_MAX + 50));
    expect([...clipped]).toHaveLength(NOTICE_TEXT_MAX);
    expect(clipped.endsWith('…')).toBe(true);
  });

  it('no recorta un texto que mide justo el máximo', () => {
    const exact = 'b'.repeat(NOTICE_TEXT_MAX);
    expect(clipNoticeText(exact)).toBe(exact);
  });

  it('no parte un emoji al recortar', () => {
    const clipped = clipNoticeText('🙂'.repeat(NOTICE_TEXT_MAX + 5));
    expect([...clipped]).toHaveLength(NOTICE_TEXT_MAX);
    expect(clipped).toBe(`${'🙂'.repeat(NOTICE_TEXT_MAX - 1)}…`);
  });

  it('no deja un espacio antes de los puntos suspensivos', () => {
    const clipped = clipNoticeText(`${'c'.repeat(NOTICE_TEXT_MAX - 2)} ${'d'.repeat(20)}`);
    expect(clipped).toBe(`${'c'.repeat(NOTICE_TEXT_MAX - 2)}…`);
  });
});
