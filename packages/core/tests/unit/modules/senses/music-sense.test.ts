import { describe, expect, it } from 'vitest';
import {
  MAX_PLAYERS,
  MUSIC_LEVEL_FLOOR,
  MusicSense,
  MusicSenseSettingsSchema,
  NO_PLAYER,
  musicSenseSpec,
  parseSensesConfig,
  type AudioFlow,
  type AudioReader,
  type AudioSession,
} from '../../../../src/node.js';
import { describeSenseContract } from '../../../helpers/sense-contract.js';

class FakeReader implements AudioReader {
  next: unknown = [{ executable: 'spotify', level: 0.5 }];
  running = false;
  startSignal: AbortSignal | undefined;
  readonly reads: { flow: AudioFlow; signal: AbortSignal }[] = [];

  start(signal: AbortSignal): Promise<void> {
    this.startSignal = signal;
    if (signal.aborted) return Promise.reject(new Error('abortado'));
    this.running = true;
    return Promise.resolve();
  }

  read(flow: AudioFlow, signal: AbortSignal): Promise<readonly AudioSession[]> {
    this.reads.push({ flow, signal });
    if (signal.aborted) return Promise.reject(new Error('abortado'));
    return Promise.resolve(this.next as readonly AudioSession[]);
  }

  stop(): Promise<void> {
    this.running = false;
    return Promise.resolve();
  }
}

const settings = MusicSenseSettingsSchema.parse({
  players: {
    spotify: { name: 'Spotify' },
    vlc: { name: 'VLC' },
    'vlc-alt': { name: 'VLC' },
  },
});
const signal = new AbortController().signal;
const playing = { playing: true, player: 'Spotify' };
const stopped = { playing: false, player: NO_PLAYER };

function senseWith(next: unknown): MusicSense {
  const reader = new FakeReader();
  reader.next = next;
  return new MusicSense(settings, reader);
}

describe('MusicSenseSettingsSchema', () => {
  it('sin nada escrito, la tabla trae Spotify y se lee cada diez segundos', () => {
    const own = { players: { spotify: { name: 'Spotify' } } };
    expect(MusicSenseSettingsSchema.parse({})).toStrictEqual(own);
    expect(parseSensesConfig({}, [musicSenseSpec]).get(musicSenseSpec)).toStrictEqual({
      enabled: false,
      in_context: true,
      every_seconds: 10,
      own,
    });
  });

  const manyPlayers = Object.fromEntries(
    Array.from({ length: MAX_PLAYERS + 1 }, (_, index) => [
      `app${String(index)}`,
      { name: `Reproductor ${String(index)}` },
    ]),
  );
  it.each([
    ['el nombre reservado', { players: { spotify: { name: 'none' } } }],
    ['un nombre en dos líneas', { players: { spotify: { name: 'Spotify\nMúsica' } } }],
    [
      'el mismo ejecutable dos veces',
      { players: { Spotify: { name: 'A' }, 'spotify.exe': { name: 'B' } } },
    ],
    ['un ejecutable vacío', { players: { '.exe': { name: 'A' } } }],
    ['más de veinte reproductores', { players: manyPlayers }],
    ['una clave que no existe', { player: 'Spotify' }],
    [
      'una clave que no existe en un reproductor',
      { players: { vlc: { name: 'VLC', title: true } } },
    ],
  ])('rechaza %s', (_case, raw) => {
    expect(MusicSenseSettingsSchema.safeParse(raw).success).toBe(false);
  });
});

describe('MusicSense', () => {
  it('es local y privado, y declara los nombres sin repetir con none al final', () => {
    const sense = new MusicSense(settings, new FakeReader());
    expect({ id: sense.id, source: sense.source, scope: sense.scope }).toStrictEqual({
      id: 'music',
      source: 'local',
      scope: 'private',
    });
    expect(sense.facts).toStrictEqual({
      playing: { type: 'boolean' },
      player: { type: 'enum', values: ['Spotify', 'VLC', 'none'] },
    });
  });

  it.each(['spotify', 'C:\\Users\\x\\Spotify.EXE'])(
    'suena con %j por encima del suelo',
    async (executable) => {
      const sense = senseWith([{ executable, level: MUSIC_LEVEL_FLOOR * 2 }]);
      expect(await sense.read(signal)).toStrictEqual(playing);
    },
  );

  it('sin un reproductor de la tabla no suena música', async () => {
    const sense = senseWith([{ executable: 'chrome', level: 0.5 }]);
    expect(await sense.read(signal)).toStrictEqual(stopped);
  });

  it.each([MUSIC_LEVEL_FLOOR, 0])('con nivel %j no suena música', async (level) => {
    const sense = senseWith([{ executable: 'spotify', level }]);
    expect(await sense.read(signal)).toStrictEqual(stopped);
  });

  it('si suenan dos reproductores, dice el primero de la lista leída', async () => {
    const sense = senseWith([
      { executable: 'vlc', level: 0.2 },
      { executable: 'spotify', level: 0.8 },
    ]);
    expect(await sense.read(signal)).toStrictEqual({ playing: true, player: 'VLC' });
  });

  it('con dos sonando sigue diciendo el que ya decía, aunque cambie el orden', async () => {
    const reader = new FakeReader();
    const sense = new MusicSense(settings, reader, () => 500);
    const vlc = { executable: 'vlc', level: 0.2 };
    const spotify = { executable: 'spotify', level: 0.8 };
    reader.next = [vlc, spotify];
    expect(await sense.read(signal)).toStrictEqual({ playing: true, player: 'VLC' });
    reader.next = [spotify, vlc];
    expect(await sense.read(signal)).toStrictEqual({ playing: true, player: 'VLC' });
    reader.next = [spotify];
    expect(await sense.read(signal)).toStrictEqual(playing);
  });

  it('un programa sin nombre no es un reproductor', async () => {
    const sense = senseWith([{ executable: '', level: 0.9 }]);
    expect(await sense.read(signal)).toStrictEqual(stopped);
  });

  it('una lectura que falla no borra lo que aguantaba', async () => {
    const reader = new FakeReader();
    let now = 500;
    const sense = new MusicSense(settings, reader, () => now);
    expect(await sense.read(signal)).toStrictEqual(playing);
    reader.next = [null];
    now += 1_000;
    await expect(sense.read(signal)).rejects.toThrow('no vale');
    reader.next = [];
    now += 1_000;
    expect(await sense.read(signal)).toStrictEqual(playing);
  });

  it('cada lectura con música renueva el aguante', async () => {
    const reader = new FakeReader();
    let now = 500;
    const sense = new MusicSense(settings, reader, () => now);
    expect(await sense.read(signal)).toStrictEqual(playing);
    now += 25_000;
    expect(await sense.read(signal)).toStrictEqual(playing);
    reader.next = [];
    now += 25_000;
    expect(await sense.read(signal)).toStrictEqual(playing);
  });

  it('aguanta hasta un milisegundo antes de los treinta segundos sin sonido', async () => {
    const reader = new FakeReader();
    let now = 500;
    const sense = new MusicSense(settings, reader, () => now);
    expect(await sense.read(signal)).toStrictEqual(playing);
    reader.next = [];
    now += 29_999;
    expect(await sense.read(signal)).toStrictEqual(playing);
    now += 1;
    expect(await sense.read(signal)).toStrictEqual(stopped);
  });

  it('si el reloj retrocede, olvida el último reproductor', async () => {
    const reader = new FakeReader();
    let now = 500;
    const sense = new MusicSense(settings, reader, () => now);
    expect(await sense.read(signal)).toStrictEqual(playing);
    reader.next = [];
    now -= 1;
    expect(await sense.read(signal)).toStrictEqual(stopped);
    now += 1;
    expect(await sense.read(signal)).toStrictEqual(stopped);
  });

  it.each(['start', 'stop'])('%s olvida el último reproductor', async (method) => {
    const reader = new FakeReader();
    const sense = new MusicSense(settings, reader, () => 500);
    await sense.start(signal);
    expect(await sense.read(signal)).toStrictEqual(playing);
    reader.next = [];
    if (method === 'start') await sense.start(signal);
    else await sense.stop();
    expect(await sense.read(signal)).toStrictEqual(stopped);
  });

  it('pide siempre la salida y pasa cada señal al lector', async () => {
    const reader = new FakeReader();
    const sense = new MusicSense(settings, reader);
    const first = new AbortController().signal;
    const second = new AbortController().signal;
    await sense.start(signal);
    await sense.read(first);
    await sense.read(second);
    expect(reader.startSignal).toBe(signal);
    expect(reader.reads.map(({ flow }) => flow)).toStrictEqual(['output', 'output']);
    expect(reader.reads[0]?.signal).toBe(first);
    expect(reader.reads[1]?.signal).toBe(second);
    await sense.stop();
  });

  it.each([
    ['algo que no es una lista', {}],
    ['un elemento nulo', [null]],
    ['un ejecutable numérico', [{ executable: 7, level: 0.5 }]],
    ['un nivel ausente', [{ executable: 'spotify' }]],
    ['un nivel que no es un número', [{ executable: 'spotify', level: Number.NaN }]],
    ['un nivel negativo', [{ executable: 'spotify', level: -0.1 }]],
    ['un nivel infinito', [{ executable: 'spotify', level: Infinity }]],
    ['un elemento inválido después del primero que suena', [{ executable: 'vlc', level: 1 }, null]],
  ])('rechaza %s', async (_case, reading) => {
    await expect(senseWith(reading).read(signal)).rejects.toThrow(
      'el equipo dio una lista de sonido que no vale',
    );
  });

  it('cambiar la tabla después no mueve lo que declara ni lo que dice', async () => {
    const own = MusicSenseSettingsSchema.parse({});
    const sense = new MusicSense(own, new FakeReader());
    for (const player of Object.values(own.players)) player.name = 'Otro nombre';
    expect(await sense.read(signal)).toStrictEqual(playing);
    expect(sense.facts.player).toStrictEqual({ type: 'enum', values: ['Spotify', 'none'] });
  });
});

let reader: FakeReader | undefined;
describeSenseContract('música', {
  create: () => {
    reader = new FakeReader();
    return new MusicSense(settings, reader);
  },
  alive: () => reader?.running ?? false,
});
