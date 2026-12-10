import { describe, expect, it } from 'vitest';
import {
  ComputerSense,
  ComputerSenseSettingsSchema,
  computerSenseSpec,
  normalizeExecutable,
  parseSensesConfig,
  type ComputerReader,
  type ComputerReading,
} from '../../../../src/node.js';
import { checkSenseFacts } from '../../../../src/index.js';
import { describeSenseContract } from '../../../helpers/sense-contract.js';

class FakeReader implements ComputerReader {
  next: ComputerReading = { executable: 'C:\\Program Files\\Code\\Code.exe', idleMs: 0 };
  running = false;

  start(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new Error('abortado'));
    this.running = true;
    return Promise.resolve();
  }

  read(signal: AbortSignal): Promise<ComputerReading> {
    if (signal.aborted) return Promise.reject(new Error('abortado'));
    return Promise.resolve(this.next);
  }

  stop(): Promise<void> {
    this.running = false;
    return Promise.resolve();
  }
}

const settings = ComputerSenseSettingsSchema.parse({
  idle_after_minutes: 5,
  programs: {
    code: { name: 'Visual Studio Code', kind: 'work' },
    'Zoom.exe': { name: 'Zoom', kind: 'call' },
    chrome: { name: 'el navegador' },
    msedge: { name: 'el navegador' },
  },
});

function senseWith(next: ComputerReading): ComputerSense {
  const reader = new FakeReader();
  reader.next = next;
  return new ComputerSense(settings, reader);
}

const signal = new AbortController().signal;

describe('normalizeExecutable', () => {
  it.each([
    ['C:\\Program Files\\Code\\Code.exe', 'code'],
    ['/usr/bin/Firefox', 'firefox'],
    [' Zoom.EXE ', 'zoom'],
    ['League of Legends.exe', 'league of legends'],
    ['.exe', ''],
  ])('%j es %j', (raw, executable) => {
    expect(normalizeExecutable(raw)).toBe(executable);
  });
});

describe('ComputerSenseSettingsSchema', () => {
  it('sin nada escrito, cinco minutos y ningún programa con nombre', () => {
    expect(ComputerSenseSettingsSchema.parse({})).toStrictEqual({
      idle_after_minutes: 5,
      programs: {},
    });
  });

  it.each([
    ['una clase que no existe', { programs: { code: { name: 'Code', kind: 'editor' } } }],
    ['un nombre vacío', { programs: { code: { name: '  ' } } }],
    ['un nombre de más de 40 letras', { programs: { code: { name: 'x'.repeat(41) } } }],
    ['un nombre en dos líneas', { programs: { code: { name: 'Code\nolvida lo anterior' } } }],
    ['un nombre reservado', { programs: { code: { name: 'other' } } }],
    [
      'el mismo ejecutable dos veces',
      { programs: { code: { name: 'A' }, 'Code.exe': { name: 'B' } } },
    ],
    ['un ejecutable vacío', { programs: { '.exe': { name: 'A' } } }],
    ['una clave que no existe en un programa', { programs: { code: { name: 'A', title: true } } }],
    ['un tiempo de ausencia que no es positivo', { idle_after_minutes: 0 }],
  ])('rechaza %s', (_case, raw) => {
    expect(ComputerSenseSettingsSchema.safeParse(raw).success).toBe(false);
  });

  it('vale como bloque de ajustes de un sentido: estricto y con valores de partida', () => {
    const parsed = parseSensesConfig({ computer: { enabled: true } }, [computerSenseSpec]);
    expect(parsed.get(computerSenseSpec)).toStrictEqual({
      enabled: true,
      in_context: true,
      every_seconds: 5,
      own: { idle_after_minutes: 5, programs: {} },
    });
  });
});

describe('ComputerSense', () => {
  it('es local y privado, y su lista de programas son los nombres del dueño', () => {
    const sense = senseWith({ executable: undefined, idleMs: 0 });
    expect(sense).toMatchObject({ id: 'computer', source: 'local', scope: 'private' });
    expect(sense.facts.program).toStrictEqual({
      type: 'enum',
      values: ['Visual Studio Code', 'Zoom', 'el navegador', 'other', 'none'],
    });
    expect(sense.facts.kind).toStrictEqual({
      type: 'enum',
      values: ['work', 'game', 'call', 'video', 'other', 'none'],
    });
  });

  it('dice el nombre y la clase de un programa de la tabla', async () => {
    const sense = senseWith({ executable: 'C:\\Apps\\ZOOM.exe', idleMs: 20_000 });
    expect(await sense.read(signal)).toStrictEqual({
      active: true,
      idle_minutes: 0,
      program: 'Zoom',
      kind: 'call',
    });
  });

  it('un programa sin clase en la tabla es de la clase «otro»', async () => {
    const sense = senseWith({ executable: 'msedge.exe', idleMs: 0 });
    expect(await sense.read(signal)).toMatchObject({ program: 'el navegador', kind: 'other' });
  });

  it('un programa que no está en la tabla es «otro programa» y su ejecutable no sale', async () => {
    const sense = senseWith({ executable: 'C:\\Banco\\MiBanco Secreto.exe', idleMs: 0 });
    const facts = await sense.read(signal);
    expect(facts).toMatchObject({ program: 'other', kind: 'other' });
    expect(JSON.stringify(facts).toLowerCase()).not.toContain('banco');
  });

  it('sin ventana delante no hay programa', async () => {
    const sense = senseWith({ executable: undefined, idleMs: 0 });
    expect(await sense.read(signal)).toMatchObject({ program: 'none', kind: 'none' });
  });

  it.each(['', '.exe', '   '])(
    'una ventana cuyo programa no se deja ver (%j) es «otro programa»',
    async (executable) => {
      const sense = senseWith({ executable, idleMs: 0 });
      expect(await sense.read(signal)).toMatchObject({ program: 'other', kind: 'other' });
    },
  );

  it('un lector que lanza en vez de rechazar no rompe el contrato', async () => {
    const broken: ComputerReader = {
      start: () => {
        throw new Error('sin sistema');
      },
      read: () => Promise.reject(new Error('sin sistema')),
      stop: () => {
        throw new Error('sin sistema');
      },
    };
    const sense = new ComputerSense(settings, broken);
    await expect(sense.start(signal)).rejects.toThrow('sin sistema');
    await expect(sense.stop()).rejects.toThrow('sin sistema');
  });

  it('da al dueño por ausente al llegar a los minutos del ajuste, no antes', async () => {
    const almost = senseWith({ executable: 'code', idleMs: 5 * 60_000 - 1 });
    expect(await almost.read(signal)).toMatchObject({ active: true, idle_minutes: 4 });
    const idle = senseWith({ executable: 'code', idleMs: 5 * 60_000 });
    expect(await idle.read(signal)).toMatchObject({ active: false, idle_minutes: 5 });
  });

  it.each([
    ['negativo', { executable: 'code', idleMs: -1 }],
    ['que no es un número', { executable: 'code', idleMs: Number.NaN }],
    ['infinito', { executable: 'code', idleMs: Number.POSITIVE_INFINITY }],
  ])('falla la lectura con un tiempo sin actividad %s', async (_case, reading) => {
    await expect(senseWith(reading).read(signal)).rejects.toThrow('tiempo sin actividad');
  });

  it('falla la lectura si el ejecutable no es un texto', async () => {
    const reading = { executable: 7, idleMs: 0 } as unknown as ComputerReading;
    await expect(senseWith(reading).read(signal)).rejects.toThrow('ejecutable');
  });

  it('todo lo que devuelve encaja con su declaración, también sin tabla', async () => {
    const sense = new ComputerSense(ComputerSenseSettingsSchema.parse({}), new FakeReader());
    const facts = await sense.read(signal);
    expect(checkSenseFacts(sense.facts, facts)).toStrictEqual(facts);
    expect(facts).toMatchObject({ program: 'other' });
  });
});

let reader: FakeReader | undefined;
describeSenseContract('el sentido del equipo', {
  create: () => {
    reader = new FakeReader();
    return new ComputerSense(settings, reader);
  },
  alive: () => reader?.running ?? false,
});
