import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { Logger } from '@proyecto-shiro/core';
import {
  SensesConfigError,
  type AudioFlow,
  type AudioReader,
  type AudioSession,
  type ComputerReader,
  type ComputerReading,
  type ObsReader,
  type ObsReading,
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

/** Un lector de audio de mentira: Spotify suena y Discord tiene un micrófono abierto. */
function fakeAudioReader() {
  const sessions: Record<AudioFlow, AudioSession[]> = {
    output: [{ executable: 'C:\\Apps\\Spotify.exe', level: 0.5 }],
    input: [{ executable: 'C:\\Apps\\Discord.exe' }],
  };
  return {
    start: vi.fn((_signal: AbortSignal) => Promise.resolve()),
    read: vi.fn((flow: AudioFlow, _signal: AbortSignal) => Promise.resolve(sessions[flow])),
    stop: vi.fn(() => Promise.resolve()),
  } satisfies AudioReader;
}

/** Un lector de OBS de mentira: emite, con la escena «Juego». */
function fakeObsReader(reading: ObsReading = { open: true, streaming: true, scene: 'Juego' }) {
  return {
    start: vi.fn((_signal: AbortSignal) => Promise.resolve()),
    read: vi.fn((_signal: AbortSignal) => Promise.resolve(reading)),
    stop: vi.fn(() => Promise.resolve()),
  } satisfies ObsReader;
}

describe('buildSenses', () => {
  it('los sentidos registrados son el del equipo, la música, Discord y OBS', () => {
    expect(SENSE_SPECS.map(({ id }) => id)).toStrictEqual(['computer', 'music', 'discord', 'obs']);
  });

  it.each(SENSE_SPECS.map(({ id }) => id))(
    'el sentido registrado %s se crea al encenderlo',
    (id) => {
      // Uno registrado que nadie crea se aceptaría en la configuración sin existir.
      const senses = buildSenses(
        { [id]: { enabled: true } },
        {
          computerReader: fakeReader(),
          audioReader: fakeAudioReader(),
          obsReader: () => fakeObsReader(),
        },
      );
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
    const senses = buildSenses({
      computer: { enabled: true },
      music: { enabled: true },
      discord: { enabled: true },
    });
    expect(senses).toHaveLength(3);
  });

  it('la música y Discord se crean con su cadencia de partida, más lenta, y sin arrancar', () => {
    const audioReader = fakeAudioReader();
    const senses = buildSenses(
      { music: { enabled: true }, discord: { enabled: true, in_context: false } },
      { audioReader },
    );
    expect(senses).toMatchObject([
      { sense: { id: 'music', source: 'local', scope: 'private' }, everyMs: 10_000 },
      { sense: { id: 'discord', source: 'local', scope: 'private' }, everyMs: 10_000 },
    ]);
    expect(senses.map(({ inContext }) => inContext)).toStrictEqual([true, false]);
    expect(audioReader.start).not.toHaveBeenCalled();
  });

  it('el dueño puede acercar sus lecturas hasta el mínimo, y cambiar los reproductores', async () => {
    const [music] = buildSenses(
      { music: { enabled: true, every_seconds: 5, players: { vlc: { name: 'VLC' } } } },
      { audioReader: fakeAudioReader() },
    );
    expect(music).toMatchObject({ everyMs: 5_000 });
    const signal = new AbortController().signal;
    await music?.sense.start(signal);
    // Spotify suena, pero ya no está en la tabla.
    await expect(music?.sense.read(signal)).resolves.toStrictEqual({
      playing: false,
      player: 'none',
    });
  });

  it.each([
    ['un ajuste que la música no tiene', { music: { enabled: true, programs: {} } }],
    ['un ajuste que Discord no tiene', { discord: { enabled: true, players: {} } }],
    ['la música por debajo del mínimo', { music: { enabled: true, every_seconds: 4 } }],
  ])('con %s lanza', (_what, raw) => {
    expect(() => buildSenses(raw, { audioReader: fakeAudioReader() })).toThrow(SensesConfigError);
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

  it('la música y Discord leen cada uno por su dirección y dan datos de lista cerrada', async () => {
    const audioReader = fakeAudioReader();
    hub = createSenseHub({
      senses: buildSenses(
        { music: { enabled: true }, discord: { enabled: true } },
        { audioReader },
      ),
      logger: new Logger('error'),
    });

    hub.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(hub.get('music')).toMatchObject({
      status: 'ok',
      facts: { playing: true, player: 'Spotify' },
    });
    expect(hub.get('discord')).toMatchObject({ status: 'ok', facts: { in_call: true } });
    expect(audioReader.read.mock.calls.map(([flow]) => flow).sort()).toStrictEqual([
      'input',
      'output',
    ]);
  });
});

describe('el sentido de OBS', () => {
  afterEach(() => {
    delete process.env.OBS_WEBSOCKET_PASSWORD;
  });

  it('se crea con la cadencia de partida, público y sin arrancar', () => {
    const reader = fakeObsReader();
    const obsReader = vi.fn(() => reader);
    const [entry] = buildSenses({ obs: { enabled: true } }, { obsReader });
    expect(entry).toMatchObject({ everyMs: 5_000, inContext: true });
    expect(entry?.sense).toMatchObject({ id: 'obs', source: 'local', scope: 'public' });
    expect(obsReader).toHaveBeenCalledOnce();
    expect(obsReader).toHaveBeenLastCalledWith({ port: 4455 });
    expect(reader.start).not.toHaveBeenCalled();
  });

  it('da al lector el puerto, la fuente de audio y la contraseña del entorno', () => {
    process.env.OBS_WEBSOCKET_PASSWORD = 'del-entorno';
    const obsReader = vi.fn(() => fakeObsReader());
    buildSenses(
      { obs: { enabled: true, port: 4460, shiro_audio_source: 'Voz de Shiro' } },
      { obsReader },
    );
    expect(obsReader).toHaveBeenLastCalledWith({
      port: 4460,
      password: 'del-entorno',
      audioSource: 'Voz de Shiro',
    });
  });

  it('la contraseña no se puede poner en la configuración', () => {
    const obsReader = vi.fn(() => fakeObsReader());
    expect(() => buildSenses({ obs: { enabled: true, password: 'x' } }, { obsReader })).toThrow(
      SensesConfigError,
    );
    expect(obsReader).not.toHaveBeenCalled();
  });

  it('apagado no crea ningún lector', () => {
    const obsReader = vi.fn(() => fakeObsReader());
    expect(buildSenses({ obs: { enabled: false, port: 4460 } }, { obsReader })).toStrictEqual([]);
    expect(obsReader).not.toHaveBeenCalled();
  });

  it('sin lector de mentira crea el de verdad, que no conecta con nadie hasta arrancar', () => {
    const [entry] = buildSenses({ obs: { enabled: true } });
    expect(entry?.sense.id).toBe('obs');
  });

  it('en el objeto de estado da la escena con el nombre del dueño', async () => {
    const reader = fakeObsReader();
    const hub = createSenseHub({
      senses: buildSenses(
        { obs: { enabled: true, scenes: { Juego: { name: 'la escena del juego' } } } },
        { obsReader: () => reader },
      ),
      logger: new Logger('error'),
    });
    try {
      hub.start();
      await vi.waitFor(() => {
        expect(hub.get('obs')?.status).toBe('ok');
      });
      expect(hub.get('obs')).toStrictEqual({
        id: 'obs',
        source: 'local',
        scope: 'public',
        inContext: true,
        status: 'ok',
        facts: { streaming: true, scene: 'la escena del juego' },
      });
    } finally {
      await hub.dispose();
    }
    expect(reader.stop).toHaveBeenCalled();
  });
});
