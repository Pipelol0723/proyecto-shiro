import { NOTICE_TEXT_MAX } from '@proyecto-shiro/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readNotice } from '../../src/notices/notice-report';

const notice = {
  id: 'aviso-1',
  importance: 'normal',
  channel: 'desktop',
  text: 'Riega la planta.',
};

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('readNotice', () => {
  it('lee un aviso válido e ignora los demás campos', () => {
    expect(readNotice(notice)).toEqual(notice);
    expect(readNotice({ ...notice, turnId: 't1', userId: 'me', extra: 42 })).toEqual(notice);
  });

  it('admite un id de 80 caracteres', () => {
    const id = 'x'.repeat(80);
    expect(readNotice({ ...notice, id })).toEqual({ ...notice, id });
  });

  it('deja el texto en una línea y lo recorta', () => {
    const text = 'Riega la planta. ';
    const repeated = text.repeat(30).trim();
    const clipped = readNotice({ ...notice, text: `  Riega\nla planta.\r\n${repeated}  ` });

    expect(clipped?.text).toBe(`${(text + repeated).slice(0, NOTICE_TEXT_MAX - 1).trimEnd()}…`);
  });

  it.each([
    ['un texto', 'aviso'],
    ['un nulo', null],
    ['una lista', [notice]],
    ['un aviso sin id', { importance: 'normal', channel: 'desktop', text: notice.text }],
    ['un id vacío', { ...notice, id: '' }],
    ['un id en blanco', { ...notice, id: '   ' }],
    ['un id demasiado largo', { ...notice, id: 'x'.repeat(81) }],
    ['un id numérico', { ...notice, id: 1 }],
    ['una importancia desconocida', { ...notice, importance: 'urgent' }],
    ['una vía desconocida', { ...notice, channel: 'mobile' }],
    ['un texto numérico', { ...notice, text: 1 }],
    ['un texto en blanco', { ...notice, text: ' \r\n\t ' }],
    ['un texto que no se ve', { ...notice, text: ' \u200B\u200E\uFEFF ' }],
  ])('descarta %s', (_what, value) => {
    expect(readNotice(value)).toBeUndefined();
  });
});
