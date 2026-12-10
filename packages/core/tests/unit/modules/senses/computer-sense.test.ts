import { describe, expect, it } from 'vitest';
import {
  ComputerSense,
  ComputerSenseSettingsSchema,
  MAX_PROGRAMS,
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

function manyPrograms(count: number): Record<string, { name: string }> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `app${String(index)}`,
      { name: `Programa ${String(index)}` },
    ]),
  );
}

describe('normalizeExecutable', () => {
  it.each([
    ['C:\\Program Files\\Code\\Code.exe', 'code'],
    ['/usr/bin/Firefox', 'firefox'],
    [' Zoom.EXE ', 'zoom'],
    ['League of Legends.exe', 'league of legends'],
    ['.exe', ''],
    ['code .exe', 'code'],
    ['foo.exe.exe', 'foo.exe'],
    ['C:\\Apps\\', ''],
    ['\\/', ''],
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
    ['un nombre con un separador de línea', { programs: { code: { name: 'Code\u2028x' } } }],
    ['un nombre con un carácter nulo', { programs: { code: { name: 'Code\0' } } }],
    ['un nombre con un tabulador', { programs: { code: { name: 'Co\tde' } } }],
    ['un nombre que no se ve', { programs: { code: { name: '\u200b' } } }],
    ['un nombre que invierte el texto', { programs: { code: { name: 'Code\u202e' } } }],
    ['un nombre reservado', { programs: { code: { name: 'other' } } }],
    ['el otro nombre reservado', { programs: { code: { name: 'none' } } }],
    ['un nombre reservado con espacios', { programs: { code: { name: ' other ' } } }],
    [
      'el mismo ejecutable con dos rutas',
      { programs: { 'C:\\a\\foo.exe': { name: 'A' }, 'D:\\b\\FOO': { name: 'B' } } },
    ],
    ['más de 200 programas', { programs: manyPrograms(MAX_PROGRAMS + 1) }],
    ['un tiempo de ausencia de más de un día', { idle_after_minutes: 24 * 60 + 1 }],
    ['un tiempo de ausencia infinito', { idle_after_minutes: Number.POSITIVE_INFINITY }],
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

  it('acepta los límites justos', () => {
    const parsed = ComputerSenseSettingsSchema.parse({
      idle_after_minutes: 24 * 60,
      programs: { ...manyPrograms(MAX_PROGRAMS - 1), code: { name: ` ${'x'.repeat(40)} ` } },
    });
    expect(Object.keys(parsed.programs)).toHaveLength(MAX_PROGRAMS);
    expect(parsed.programs.code).toStrictEqual({ name: 'x'.repeat(40), kind: 'other' });
  });

  // `JSON.parse` deja `__proto__` como clave propia, igual que el lector de YAML.
  it('un ejecutable con nombre de propiedad heredada es un programa más', async () => {
    const raw: unknown = JSON.parse(
      '{"programs":{"constructor":{"name":"El constructor"},"__proto__":{"name":"Proto"}}}',
    );
    const parsed = ComputerSenseSettingsSchema.parse(raw);
    const reader = new FakeReader();
    const sense = new ComputerSense(parsed, reader);
    expect(Object.getPrototypeOf(parsed.programs)).not.toHaveProperty('name');
    reader.next = { executable: 'constructor.exe', idleMs: 0 };
    expect(await sense.read(signal)).toMatchObject({ program: 'El constructor' });
    reader.next = { executable: 'toString.exe', idleMs: 0 };
    expect(await sense.read(signal)).toMatchObject({ program: 'other' });
    reader.next = { executable: '__proto__.exe', idleMs: 0 };
    const facts = await sense.read(signal);
    expect(checkSenseFacts(sense.facts, facts)).toStrictEqual(facts);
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
    expect(JSON.stringify(sense.facts).toLowerCase()).not.toContain('banco');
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
      read: () => {
        throw new Error('sin sistema');
      },
      stop: () => {
        throw new Error('sin sistema');
      },
    };
    const sense = new ComputerSense(settings, broken);
    await expect(sense.start(signal)).rejects.toThrow('sin sistema');
    await expect(sense.read(signal)).rejects.toThrow('sin sistema');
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

  it.each([7, null, {}])('falla la lectura si el ejecutable es %j', async (executable) => {
    const reading = { executable, idleMs: 0 } as unknown as ComputerReading;
    await expect(senseWith(reading).read(signal)).rejects.toThrow('ejecutable');
  });

  it('falla la lectura si el tiempo sin actividad es un texto', async () => {
    const reading = { executable: 'code', idleMs: '0' } as unknown as ComputerReading;
    await expect(senseWith(reading).read(signal)).rejects.toThrow('tiempo sin actividad');
  });

  it('con un ajuste de menos de un minuto, ausente y cero minutos a la vez', async () => {
    const quick = ComputerSenseSettingsSchema.parse({ idle_after_minutes: 0.5 });
    const reader = new FakeReader();
    reader.next = { executable: 'code', idleMs: 40_000 };
    const facts = await new ComputerSense(quick, reader).read(signal);
    expect(facts).toMatchObject({ active: false, idle_minutes: 0 });
  });

  it('cambiar los ajustes después no mueve lo que el sentido declara ni lo que dice', async () => {
    const own = ComputerSenseSettingsSchema.parse({ programs: { code: { name: 'Code' } } });
    const reader = new FakeReader();
    const sense = new ComputerSense(own, reader);
    for (const program of Object.values(own.programs)) program.name = 'Otro nombre';
    const facts = await sense.read(signal);
    expect(facts).toMatchObject({ program: 'Code' });
    expect(checkSenseFacts(sense.facts, facts)).toStrictEqual(facts);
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

describeSenseContract('el sentido del equipo, sin tabla', {
  create: () => {
    reader = new FakeReader();
    return new ComputerSense(ComputerSenseSettingsSchema.parse({}), reader);
  },
  alive: () => reader?.running ?? false,
});

describeSenseContract('el sentido del equipo, con la tabla llena', {
  create: () => {
    reader = new FakeReader();
    const full = ComputerSenseSettingsSchema.parse({ programs: manyPrograms(MAX_PROGRAMS) });
    return new ComputerSense(full, reader);
  },
  alive: () => reader?.running ?? false,
});
