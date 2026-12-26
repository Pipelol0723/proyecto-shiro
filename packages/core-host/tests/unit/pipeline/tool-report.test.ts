/**
 * Lo que se cuenta de una acción fuera del servidor (ADR 0022, nota del
 * 2026-12-25): qué herramienta, sobre qué y cómo acabó. Ni los argumentos
 * enteros ni la salida.
 */

import { describe, expect, it } from 'vitest';
import type { ToolTurnMetadata } from '@proyecto-shiro/core';
import { toToolReport } from '../../../src/pipeline/tool-report.js';

const metadata = (over: Partial<ToolTurnMetadata> = {}): ToolTurnMetadata => ({
  kind: 'tool',
  toolId: 'fs:write',
  toolName: 'fs_write',
  args: { path: 'notas/pendientes.md', content: 'llamar al taller' },
  result: { ok: true, output: 'escrito' },
  approved: true,
  ...over,
});

describe('toToolReport', () => {
  it('dice qué herramienta, sobre qué y cómo acabó, sin el contenido ni la salida', () => {
    expect(toToolReport(metadata())).toEqual({
      toolId: 'fs:write',
      subject: 'notas/pendientes.md',
      ok: true,
      approved: true,
    });
  });

  it.each([
    ['la orden con sus argumentos', { command: 'git', args: ['status', '-s'] }, 'git status -s'],
    ['la orden sola', { command: 'npm test' }, 'npm test'],
    [
      'el texto de un recordatorio',
      { text: 'llamar al taller', in_seconds: 60 },
      'llamar al taller',
    ],
    ['el tema de un cambio propio', { topic: 'el chat', summary: 'largo' }, 'el chat'],
    ['el título de un PR', { title: 'feat: algo', body: 'largo' }, 'feat: algo'],
    ['en una línea', { text: '  llamar\n al   taller ' }, 'llamar al taller'],
  ])('saca de los argumentos %s', (_what, args, subject) => {
    expect(toToolReport(metadata({ args }))?.subject).toBe(subject);
  });

  it.each([
    ['sin argumentos', undefined],
    ['con argumentos que no son un objeto', 'notas.md'],
    ['con uno que no conoce', { id: 'r1' }],
    ['con uno conocido que no es texto', { path: 7 }],
    ['con uno vacío', { path: '  ' }],
  ])('%s no inventa sobre qué fue', (_what, args) => {
    expect(toToolReport(metadata({ args }))).toEqual({
      toolId: 'fs:write',
      ok: true,
      approved: true,
    });
  });

  it('lo largo se recorta', () => {
    const { subject = '' } = toToolReport(metadata({ args: { text: 'a'.repeat(500) } })) ?? {};
    expect(subject).toHaveLength(121);
    expect(subject.endsWith('…')).toBe(true);
  });

  it('una acción que falló o que no se aprobó lo dice', () => {
    const result = { ok: false, output: 'ENOENT' };
    expect(toToolReport(metadata({ result }))).toMatchObject({ ok: false, approved: true });
    expect(toToolReport(metadata({ result, approved: false }))).toMatchObject({
      ok: false,
      approved: false,
    });
    expect(toToolReport(metadata({ approved: null }))).toMatchObject({ ok: true, approved: null });
  });

  it.each([
    ['nada', undefined],
    ['una sesión de self-dev', { kind: 'selfdev', topic: 'x', ok: true }],
    ['una forma antigua sin resultado', { kind: 'tool', toolId: 'fs:read' }],
  ])('de %s no cuenta nada', (_what, stored) => {
    expect(toToolReport(stored)).toBeUndefined();
  });
});
