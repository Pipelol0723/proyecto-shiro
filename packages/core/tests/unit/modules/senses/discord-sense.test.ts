import { describe, expect, it } from 'vitest';
import {
  DISCORD_EXECUTABLES,
  DiscordSense,
  DiscordSenseSettingsSchema,
  discordSenseSpec,
  parseSensesConfig,
  type AudioFlow,
  type AudioReader,
  type AudioSession,
} from '../../../../src/node.js';
import { describeSenseContract } from '../../../helpers/sense-contract.js';

class FakeReader implements AudioReader {
  next: unknown = [{ executable: 'discord' }];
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

const signal = new AbortController().signal;

function senseWith(next: unknown): DiscordSense {
  const reader = new FakeReader();
  reader.next = next;
  return new DiscordSense(reader);
}

describe('DiscordSenseSettingsSchema', () => {
  it('no tiene ajustes propios y se lee cada diez segundos', () => {
    expect(DiscordSenseSettingsSchema.parse({})).toStrictEqual({});
    expect(parseSensesConfig({}, [discordSenseSpec]).get(discordSenseSpec)).toStrictEqual({
      enabled: false,
      in_context: true,
      every_seconds: 10,
      own: {},
    });
  });

  it('rechaza una clave que no existe', () => {
    expect(DiscordSenseSettingsSchema.safeParse({ channel: 'voz' }).success).toBe(false);
  });
});

describe('DiscordSense', () => {
  it('es local y privado, y solo declara si hay llamada', () => {
    const sense = new DiscordSense(new FakeReader());
    expect({ id: sense.id, source: sense.source, scope: sense.scope }).toStrictEqual({
      id: 'discord',
      source: 'local',
      scope: 'private',
    });
    expect(sense.facts).toStrictEqual({ in_call: { type: 'boolean' } });
  });

  it('reconoce las cuatro ediciones de Discord', () => {
    expect(DISCORD_EXECUTABLES).toStrictEqual([
      'discord',
      'discordptb',
      'discordcanary',
      'discorddevelopment',
    ]);
  });

  it.each(DISCORD_EXECUTABLES)(
    'hay llamada con %s, también con ruta y mayúsculas',
    async (name) => {
      const sense = senseWith([
        { executable: 'chrome' },
        { executable: `C:\\Apps\\${name.toUpperCase()}.EXE` },
      ]);
      expect(await sense.read(signal)).toStrictEqual({ in_call: true });
    },
  );

  it('con la lista vacía no hay llamada', async () => {
    expect(await senseWith([]).read(signal)).toStrictEqual({ in_call: false });
  });

  it('un programa sin nombre no es Discord', async () => {
    expect(await senseWith([{ executable: '' }]).read(signal)).toStrictEqual({ in_call: false });
  });

  it('con otros programas no hay llamada', async () => {
    const sense = senseWith([{ executable: 'chrome' }, { executable: 'zoom' }]);
    expect(await sense.read(signal)).toStrictEqual({ in_call: false });
  });

  it('pide siempre el micrófono y pasa cada señal al lector', async () => {
    const reader = new FakeReader();
    const sense = new DiscordSense(reader);
    const first = new AbortController().signal;
    const second = new AbortController().signal;
    await sense.start(signal);
    await sense.read(first);
    await sense.read(second);
    expect(reader.startSignal).toBe(signal);
    expect(reader.reads.map(({ flow }) => flow)).toStrictEqual(['input', 'input']);
    expect(reader.reads[0]?.signal).toBe(first);
    expect(reader.reads[1]?.signal).toBe(second);
    await sense.stop();
  });

  it('no mira el nivel del micrófono', async () => {
    const sense = senseWith([
      {
        executable: 'discord',
        get level() {
          throw new Error('se leyó el nivel');
        },
      },
    ]);
    expect(await sense.read(signal)).toStrictEqual({ in_call: true });
  });

  it.each([
    ['algo que no es una lista', {}],
    ['un elemento nulo', [null]],
    ['un ejecutable ausente', [{}]],
    ['un ejecutable numérico', [{ executable: 7 }]],
    ['un elemento inválido después de Discord', [{ executable: 'discord' }, null]],
  ])('rechaza %s', async (_case, reading) => {
    await expect(senseWith(reading).read(signal)).rejects.toThrow(
      'el equipo dio una lista de micrófonos que no vale',
    );
  });
});

let reader: FakeReader | undefined;
describeSenseContract('Discord', {
  create: () => {
    reader = new FakeReader();
    return new DiscordSense(reader);
  },
  alive: () => reader?.running ?? false,
});
