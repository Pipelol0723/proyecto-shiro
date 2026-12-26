/** Qué filas salen en el hilo, y qué dicen (RD-4). Funciones puras. */

import { describe, expect, it } from 'vitest';
import type { CompanionMessage, ToolAction } from '../../src/state/companion-reducer';
import {
  threadItems,
  threadTail,
  type ThreadInput,
  type ThreadItem,
} from '../../src/screens/Conversation/thread-view';
import { clockTime, dayLabel } from '../../src/screens/Conversation/thread-time';
import { describeAction } from '../../src/screens/Conversation/tool-action-text';

/** Una hora local: los días del hilo son los del calendario del dueño. */
const at = (day: number, hour = 12, minute = 0): string =>
  new Date(2026, 11, day, hour, minute).toISOString();
const TODAY = '2026-12-25';

const user = (over: Partial<CompanionMessage> = {}): CompanionMessage => ({
  role: 'user',
  text: 'hola',
  timestamp: at(25),
  turnId: 't1',
  ...over,
});
const shiro = (over: Partial<CompanionMessage> = {}): CompanionMessage => ({
  role: 'shiro',
  text: 'Hola.',
  timestamp: at(25),
  turnId: 't1',
  ...over,
});
const view = (history: CompanionMessage[], over: Partial<ThreadInput> = {}): ThreadInput => ({
  history,
  pendingTurnIds: [],
  subtitle: '',
  today: TODAY,
  ...over,
});
const kinds = (items: ThreadItem[]): string[] => items.map(({ kind }) => kind);
const find = <K extends ThreadItem['kind']>(
  items: ThreadItem[],
  kind: K,
): Extract<ThreadItem, { kind: K }>[] =>
  items.filter((item): item is Extract<ThreadItem, { kind: K }> => item.kind === kind);

const noKey = { reason: 'missing-key', tier: 'cloud' } as const;
const ollamaDown = { reason: 'unavailable', tier: 'local' } as const;

describe('los días', () => {
  it('cada día empieza con su separador, una sola vez', () => {
    const items = threadItems(
      view([user({ timestamp: at(23) }), shiro({ timestamp: at(24) }), user(), shiro()]),
    );
    expect(kinds(items)).toEqual(['day', 'message', 'day', 'message', 'day', 'message', 'message']);
    expect(find(items, 'day').map(({ label }) => label)).toEqual([
      'Miércoles, 23 de diciembre',
      'Ayer',
      'Hoy',
    ]);
  });

  it('un mensaje sin fecha legible no abre un día', () => {
    expect(kinds(threadItems(view([user(), shiro({ timestamp: '' })])))).toEqual([
      'day',
      'message',
      'message',
    ]);
  });

  it('de otro año, dice cuál', () => {
    expect(dayLabel('2025-12-31', TODAY)).toBe('Miércoles, 31 de diciembre de 2025');
  });

  it('la hora va en 24 horas, y medianoche es 00', () => {
    expect(clockTime(at(25, 21, 5))).toBe('21:05');
    expect(clockTime(at(25, 0, 7))).toBe('00:07');
    expect(clockTime('nada')).toBeUndefined();
  });
});

describe('las acciones', () => {
  const action = (over: Partial<ToolAction> = {}): ToolAction => ({
    toolId: 'fs:write',
    subject: 'notas/pendientes.md',
    ok: true,
    approved: true,
    timestamp: at(25, 21, 1),
    ...over,
  });

  it('van tras el mensaje que las pidió y antes de la respuesta', () => {
    const items = threadItems(
      view([user({ actions: [action({ toolId: 'fs:read' }), action()] }), shiro()]),
    );
    expect(kinds(items)).toEqual(['day', 'message', 'action', 'action', 'message']);
    expect(new Set(items.map(({ key }) => key)).size).toBe(items.length);
  });

  it.each([
    [action(), 'Escribí', 'notas/pendientes.md', 'con tu permiso'],
    [action({ approved: null, toolId: 'fs:read' }), 'Leí', 'notas/pendientes.md', undefined],
    [action({ ok: false }), 'Intenté escribir', 'notas/pendientes.md', 'no salió'],
    [
      action({ ok: false, approved: false, toolId: 'fs:delete' }),
      'Quise borrar',
      'notas/pendientes.md',
      'no tuve tu permiso',
    ],
    [
      action({ toolId: 'shell:exec', subject: 'npm test' }),
      'Ejecuté',
      'npm test',
      'con tu permiso',
    ],
    [
      action({ toolId: 'reminders:create', subject: 'llamar al taller', approved: null }),
      'Apunté un recordatorio:',
      'llamar al taller',
      undefined,
    ],
    [
      action({ toolId: 'reminders:list', subject: undefined, approved: null }),
      'Miré tus recordatorios',
      undefined,
      undefined,
    ],
    [action({ subject: undefined }), 'Escribí un archivo', undefined, 'con tu permiso'],
    // Una herramienta nueva de un servidor más nuevo: se dice cuál, sin inventar.
    [
      action({ toolId: 'casa:luz', subject: 'salón', approved: null }),
      'Usé',
      'casa:luz',
      undefined,
    ],
  ])('%#: se cuentan en primera persona', (entry, verb, subject, note) => {
    expect(describeAction(entry)).toEqual({
      verb,
      ...(subject === undefined ? {} : { subject }),
      ...(note === undefined ? {} : { note }),
    });
  });
});

describe('el turno que falla', () => {
  const failure = (input: ThreadInput) => find(threadItems(input), 'failure')[0];

  it('sin respuesta: dice que no pudo, por qué, y deja reintentar', () => {
    const item = failure(view([user({ failures: [noKey, ollamaDown] })]));
    expect(item?.failure).toMatchObject({ outcome: 'lost', title: 'No pude responder' });
    expect(item?.failure.causes).toEqual([
      expect.stringMatching(/clave/) as string,
      expect.stringMatching(/Ollama/) as string,
    ]);
    expect(item?.failure.checkKey).toBe(true);
    expect(item?.retry).toBe('hola');
  });

  it('solo se reintenta lo último: con algo después, se queda como constancia', () => {
    const item = failure(view([user({ failures: [ollamaDown] }), user({ turnId: 't2' })]));
    expect(item?.failure.checkKey).toBe(false);
    expect(item?.retry).toBeUndefined();
  });

  it('mientras el modelo local lo intenta, lo dice y no ofrece reintentar', () => {
    const item = failure(view([user({ failures: [noKey] })], { pendingTurnIds: ['t1'] }));
    expect(item?.failure).toMatchObject({ outcome: 'trying', title: 'Pruebo con el modelo local' });
    expect(item?.retry).toBeUndefined();
  });

  it('con la respuesta del modelo local, dice con cuál contestó', () => {
    const items = threadItems(view([user({ failures: [noKey] }), shiro()]));
    expect(kinds(items)).toEqual(['day', 'message', 'failure', 'message']);
    expect(find(items, 'failure')[0]?.failure).toMatchObject({
      outcome: 'answered',
      title: 'Contesté con el modelo local',
    });
  });

  it('con respuesta, un fallo que no es de la nube no se cuenta: contestó', () => {
    expect(failure(view([user({ failures: [ollamaDown] }), shiro()]))).toBeUndefined();
  });

  it('la respuesta de otro turno no cuenta como la suya', () => {
    const item = failure(view([user({ failures: [ollamaDown] }), shiro({ turnId: 'otro' })]));
    expect(item?.failure.outcome).toBe('lost');
  });
});

describe('la voz', () => {
  it('marca el mensaje que suena: el último con ese texto', () => {
    const items = threadItems(
      view([shiro(), user(), shiro(), shiro({ text: 'Otra cosa.' })], { subtitle: 'Hola.' }),
    );
    expect(find(items, 'message').map(({ sounding }) => sounding)).toEqual([
      false,
      false,
      true,
      false,
    ]);
  });

  it('la voz cortada va justo debajo de su mensaje', () => {
    const items = threadItems(view([shiro({ voiceCut: true }), user()]));
    expect(kinds(items)).toEqual(['day', 'message', 'voice-cut', 'message']);
    expect(find(items, 'voice-cut')[0]?.text).toBe('Hola.');
  });
});

describe('lo último, para contarlo también en el escenario', () => {
  it.each<[string, CompanionMessage[], string | undefined]>([
    ['una conversación normal', [user(), shiro()], undefined],
    ['un turno que falló', [user({ failures: [ollamaDown] })], 'failure'],
    ['una respuesta tras fallar la nube', [user({ failures: [noKey] }), shiro()], 'failure'],
    ['una voz cortada', [user(), shiro({ voiceCut: true })], 'voice-cut'],
    [
      'algo que Shiro dijo después de un fallo',
      [user({ failures: [ollamaDown] }), shiro({ turnId: 's1' })],
      undefined,
    ],
    ['nada', [], undefined],
  ])('%s', (_what, history, kind) => {
    expect(threadTail(view(history))?.kind).toBe(kind);
  });
});
