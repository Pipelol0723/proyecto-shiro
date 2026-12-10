import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { Logger } from '@proyecto-shiro/core';
import {
  SensesConfigError,
  type ComputerReader,
  type ComputerReading,
} from '@proyecto-shiro/core/node';
import { createSenseHub, type SenseHub } from '../../../src/senses/sense-hub.js';
import { buildSenses, SENSE_SPECS } from '../../../src/senses/sense-registry.js';

function fakeReader(reading: ComputerReading = { executable: 'C:\\Apps\\Code.exe', idleMs: 0 }) {
  return {
    start: vi.fn((_signal: AbortSignal) => Promise.resolve()),
    read: vi.fn((_signal: AbortSignal) => Promise.resolve(reading)),
    stop: vi.fn(() => Promise.resolve()),
  } satisfies ComputerReader;
}

describe('buildSenses', () => {
  it('el único sentido registrado es el del equipo', () => {
    expect(SENSE_SPECS.map(({ id }) => id)).toStrictEqual(['computer']);
  });

  it.each(SENSE_SPECS.map(({ id }) => id))(
    'el sentido registrado %s se crea al encenderlo',
    (id) => {
      // Uno registrado que nadie crea se aceptaría en la configuración sin existir.
      const senses = buildSenses({ [id]: { enabled: true } }, { computerReader: fakeReader() });
      expect(senses.map(({ sense }) => sense.id)).toStrictEqual([id]);
    },
  );

  it.each([undefined, null, {}, { computer: {} }, { computer: { enabled: false } }])(
    'con el bloque %j no crea ningún sentido',
    (raw) => {
      const computerReader = fakeReader();
      expect(buildSenses(raw, { computerReader })).toStrictEqual([]);
      expect(computerReader.start).not.toHaveBeenCalled();
    },
  );

  it('crea el del equipo con la cadencia de partida y sin arrancarlo', () => {
    const computerReader = fakeReader();
    const senses = buildSenses({ computer: { enabled: true } }, { computerReader });
    expect(senses).toHaveLength(1);
    expect(senses[0]).toMatchObject({ everyMs: 5_000, inContext: true });
    expect(senses[0]?.sense).toMatchObject({ id: 'computer', source: 'local', scope: 'private' });
    expect(computerReader.start).not.toHaveBeenCalled();
  });

  it('respeta la cadencia y si sus datos llegan a un modelo', () => {
    const senses = buildSenses(
      { computer: { enabled: true, every_seconds: 30, in_context: false } },
      { computerReader: fakeReader() },
    );
    expect(senses[0]).toMatchObject({ everyMs: 30_000, inContext: false });
  });

  it.each([
    ['un sentido que no existe', { computr: { enabled: true } }],
    ['una clave que no existe', { computer: { enabld: true } }],
    ['una cadencia por debajo del mínimo', { computer: { enabled: true, every_seconds: 1 } }],
    ['un bloque que no es un bloque', ['computer']],
  ])('con %s no devuelve nada: lanza', (_what, raw) => {
    expect(() => buildSenses(raw, { computerReader: fakeReader() })).toThrow(SensesConfigError);
  });

  it('sin lector de mentira pone el de Windows, que no carga nada hasta arrancar', () => {
    // Vale en cualquier sistema: fuera de Windows falla al arrancar, no al crearlo.
    const senses = buildSenses({ computer: { enabled: true } });
    expect(senses).toHaveLength(1);
  });
});

describe('el bloque senses: que trae el repositorio', () => {
  const file = new URL('../../../../../config/modules.config.yaml', import.meta.url);
  const shipped = (parseYaml(readFileSync(file, 'utf8')) as { senses?: Record<string, unknown> })
    .senses;

  it('vale y viene con todo apagado', () => {
    expect(shipped).toBeDefined();
    expect(buildSenses(shipped)).toStrictEqual([]);
  });

  it('su tabla de programas de partida vale al encender el sentido del equipo', async () => {
    const computer = shipped?.computer as { programs: Record<string, unknown> };
    expect(Object.keys(computer.programs).length).toBeGreaterThan(10);

    // Un ejecutable de la tabla sale con el nombre que le da.
    const [entry] = buildSenses(
      { computer: { ...computer, enabled: true } },
      { computerReader: fakeReader({ executable: 'C:\\Apps\\Zoom.exe', idleMs: 0 }) },
    );
    expect(entry).toMatchObject({ everyMs: 5_000, inContext: true });
    const signal = new AbortController().signal;
    await entry?.sense.start(signal);
    await expect(entry?.sense.read(signal)).resolves.toMatchObject({
      program: 'Zoom',
      kind: 'call',
    });
  });
});

describe('lo que crea, en el objeto de estado', () => {
  let hub: SenseHub | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    const disposing = hub?.dispose();
    await vi.advanceTimersByTimeAsync(5_000);
    await disposing;
    hub = undefined;
    vi.useRealTimers();
  });

  it('el sentido del equipo lee y da datos de lista cerrada', async () => {
    const computerReader = fakeReader();
    const senses = buildSenses(
      {
        computer: {
          enabled: true,
          programs: { 'code.exe': { name: 'Visual Studio Code', kind: 'work' } },
        },
      },
      { computerReader },
    );
    hub = createSenseHub({ senses, logger: new Logger('error') });
    expect(hub.get('computer')).toMatchObject({ status: 'unknown' });

    hub.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(hub.all()).toStrictEqual([
      {
        id: 'computer',
        source: 'local',
        scope: 'private',
        inContext: true,
        status: 'ok',
        facts: { active: true, idle_minutes: 0, program: 'Visual Studio Code', kind: 'work' },
      },
    ]);
    expect(computerReader.start).toHaveBeenCalledOnce();
  });

  it('si el lector no arranca, el sentido queda en failing y sin datos', async () => {
    const computerReader = fakeReader();
    computerReader.start.mockRejectedValue(new Error('no se pudieron enlazar las llamadas'));
    hub = createSenseHub({
      senses: buildSenses({ computer: { enabled: true } }, { computerReader }),
      logger: new Logger('error'),
    });

    hub.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(hub.get('computer')).toMatchObject({ status: 'failing' });
    expect(hub.get('computer')).not.toHaveProperty('facts');
    expect(computerReader.read).not.toHaveBeenCalled();
  });
});
