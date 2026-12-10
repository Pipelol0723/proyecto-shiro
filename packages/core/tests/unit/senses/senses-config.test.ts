import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SensesConfigError, parseSensesConfig, type SenseSettingsSpec } from '../../../src/node.js';

const computer: SenseSettingsSpec<{ idle_after_minutes: number }> = {
  id: 'computer',
  source: 'local',
  own: z.strictObject({ idle_after_minutes: z.number().positive().default(5) }),
};
const mail: SenseSettingsSpec<Record<string, never>> = {
  id: 'mail',
  source: 'network',
  own: z.strictObject({}),
};
const registered = [computer, mail];

function problem(raw: unknown): string {
  try {
    parseSensesConfig(raw, registered);
  } catch (err) {
    expect(err).toBeInstanceOf(SensesConfigError);
    return (err as Error).message;
  }
  throw new Error('no lanzó');
}

describe('parseSensesConfig', () => {
  it.each([undefined, null, {}])('con el bloque en %j todos vienen apagados', (raw) => {
    const settings = parseSensesConfig(raw, registered);
    expect(settings.get(computer)).toStrictEqual({
      enabled: false,
      in_context: true,
      every_seconds: 5,
      own: { idle_after_minutes: 5 },
    });
    expect(settings.get(mail)).toStrictEqual({
      enabled: false,
      in_context: true,
      every_seconds: 60,
      own: {},
    });
  });

  it('acepta un bloque completo y separa los ajustes propios de los comunes', () => {
    const settings = parseSensesConfig(
      {
        computer: { enabled: true, in_context: false, every_seconds: 30, idle_after_minutes: 10 },
      },
      registered,
    );
    expect(settings.get(computer)).toStrictEqual({
      enabled: true,
      in_context: false,
      every_seconds: 30,
      own: { idle_after_minutes: 10 },
    });
    expect(settings.get(mail).enabled).toBe(false);
  });

  it('un sub-bloque con todo comentado es un bloque vacío', () => {
    expect(parseSensesConfig({ computer: null }, registered).get(computer).enabled).toBe(false);
  });

  it('un sentido sin registrar es un error', () => {
    expect(problem({ spotify: { enabled: true } })).toBe(
      'config senses inválida — spotify: no hay ningún sentido con ese nombre (los que hay: computer, mail)',
    );
  });

  it('una clave que no existe en un sentido es un error', () => {
    expect(problem({ computer: { enbled: true } })).toContain('computer.enbled: ');
  });

  it.each([
    ['local', { computer: { every_seconds: 4 } }, 'computer.every_seconds: '],
    ['de red', { mail: { every_seconds: 59 } }, 'mail.every_seconds: '],
  ])('no deja preguntar a un sentido %s más seguido que su mínimo', (_source, raw, path) => {
    expect(problem(raw)).toContain(path);
  });

  it.each([
    ['un ajuste común de otro tipo', { computer: { enabled: 'sí' } }, 'computer.enabled: '],
    [
      'un ajuste propio fuera de rango',
      { computer: { idle_after_minutes: 0 } },
      'computer.idle_after_minutes: ',
    ],
    [
      'un sentido que no es un bloque',
      { computer: true },
      'computer: tiene que ser un bloque de ajustes',
    ],
  ])('rechaza %s', (_case, raw, path) => {
    expect(problem(raw)).toContain(path);
  });

  it.each(['computer', ['computer'], 5])('rechaza un bloque raíz que es %j', (raw) => {
    expect(problem(raw)).toBe('config senses inválida — <raíz>: tiene que ser un bloque');
  });

  it('cuenta todos los problemas juntos', () => {
    const message = problem({
      spotify: {},
      computer: { enabled: 1, color: 'azul' },
      mail: { every_seconds: 1 },
    });
    expect(message).toContain('spotify: no hay ningún sentido con ese nombre');
    expect(message).toContain('computer.enabled: ');
    expect(message).toContain('computer.color: ');
    expect(message).toContain('mail.every_seconds: ');
  });

  it('sin sentidos registrados, cualquier clave es un error', () => {
    expect(() => parseSensesConfig({ computer: {} }, [])).toThrow(
      'computer: no hay ningún sentido con ese nombre (no hay ninguno)',
    );
    expect(() => parseSensesConfig(undefined, [])).not.toThrow();
  });
});

describe('parseSensesConfig, fallos de quien registra un sentido', () => {
  it('no admite el mismo sentido dos veces', () => {
    expect(() => parseSensesConfig({}, [computer, { ...computer }])).toThrow(
      'el sentido computer está registrado dos veces',
    );
  });

  it('no admite ajustes propios que dejan pasar claves sin declarar', () => {
    const loose = { ...computer, own: z.object({}) };
    expect(() => parseSensesConfig({}, [loose])).toThrow(
      'los ajustes propios del sentido computer no son estrictos',
    );
  });

  it('no admite ajustes propios sin valor de partida', () => {
    const required = { ...computer, own: z.strictObject({ table: z.string() }) };
    expect(() => parseSensesConfig({}, [required])).toThrow(
      'el sentido computer tiene ajustes propios sin valor de partida',
    );
  });

  it('no da los ajustes de un sentido que no se registró al validar', () => {
    const settings = parseSensesConfig({}, [mail]);
    expect(() => settings.get(computer)).toThrow(
      'el sentido computer no se registró al validar la configuración',
    );
    expect(() => settings.get({ ...mail })).toThrow('el sentido mail no se registró');
  });
});

describe('parseSensesConfig, casos de borde', () => {
  // `JSON.parse` deja `__proto__` como clave propia, igual que el lector de YAML.
  it('una clave __proto__ dentro de un sentido es una clave que no existe', () => {
    const raw: unknown = JSON.parse('{"computer":{"__proto__":{"enabled":true}}}');
    expect(problem(raw)).toContain('computer.__proto__: ');
  });

  it('un sentido que se llame __proto__ o constructor no existe', () => {
    const raw: unknown = JSON.parse('{"__proto__":{},"constructor":{}}');
    const message = problem(raw);
    expect(message).toContain('__proto__: no hay ningún sentido con ese nombre');
    expect(message).toContain('constructor: no hay ningún sentido con ese nombre');
  });

  it('un sentido registrado con un nombre heredado no lee nada de Object.prototype', () => {
    const spec: SenseSettingsSpec<Record<string, never>> = {
      id: 'constructor',
      source: 'local',
      own: z.strictObject({}),
    };
    expect(parseSensesConfig({}, [spec]).get(spec)).toStrictEqual({
      enabled: false,
      in_context: true,
      every_seconds: 5,
      own: {},
    });
  });

  it.each([[[]], [['enabled']], ['x'], [5]])('rechaza un sentido que es %j', (block) => {
    expect(problem({ computer: block })).toContain('computer: tiene que ser un bloque de ajustes');
  });

  it.each([Number.NaN, Infinity, '10', null, -5])('rechaza every_seconds en %j', (every) => {
    expect(problem({ computer: { every_seconds: every } })).toContain('computer.every_seconds: ');
  });

  it('acepta la cadencia justa del mínimo de cada fuente', () => {
    const settings = parseSensesConfig(
      { computer: { every_seconds: 5 }, mail: { every_seconds: 60 } },
      registered,
    );
    expect(settings.get(computer).every_seconds).toBe(5);
    expect(settings.get(mail).every_seconds).toBe(60);
  });

  it('rechaza in_context con otro tipo', () => {
    expect(problem({ computer: { in_context: 'no' } })).toContain('computer.in_context: ');
  });

  it('acepta ajustes propios con valor de partida también en la raíz', () => {
    const spec: SenseSettingsSpec<{ player: string }> = {
      id: 'music',
      source: 'local',
      own: z.strictObject({ player: z.string().default('any') }).default({ player: 'any' }),
    };
    expect(parseSensesConfig({ music: {} }, [spec]).get(spec).own).toStrictEqual({ player: 'any' });
    expect(() => parseSensesConfig({ music: { plyer: 'x' } }, [spec])).toThrow('music.plyer: ');
  });
});

describe('parseSensesConfig, cadencia de partida', () => {
  const spec = { ...computer, everySeconds: 10 };

  it('usa la cadencia de partida del sentido', () => {
    expect(parseSensesConfig({}, [spec]).get(spec).every_seconds).toStrictEqual(10);
  });

  it('el dueño puede bajar la cadencia hasta el mínimo de la fuente', () => {
    const settings = parseSensesConfig({ computer: { every_seconds: 5 } }, [spec]);
    expect(settings.get(spec).every_seconds).toStrictEqual(5);
    expect(() => parseSensesConfig({ computer: { every_seconds: 4 } }, [spec])).toThrow(
      'computer.every_seconds: ',
    );
  });

  it.each([4, Number.NaN, Infinity])('rechaza una cadencia de partida de %j', (everySeconds) => {
    expect(() => parseSensesConfig({}, [{ ...spec, everySeconds }])).toThrow(
      'el sentido computer tiene una cadencia de partida por debajo del mínimo',
    );
  });
});
