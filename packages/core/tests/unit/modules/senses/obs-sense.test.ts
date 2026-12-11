import { describe, expect, it } from 'vitest';
import {
  MAX_SCENES,
  ObsSense,
  ObsSenseSettingsSchema,
  obsSenseSpec,
  parseSensesConfig,
  type ObsReader,
  type ObsReading,
} from '../../../../src/node.js';
import { checkSenseFacts } from '../../../../src/index.js';
import { describeSenseContract } from '../../../helpers/sense-contract.js';

class FakeReader implements ObsReader {
  next: unknown = { open: true, streaming: true, scene: 'Juego', sourceMuted: false };
  running = false;
  startSignal: AbortSignal | undefined;
  readSignal: AbortSignal | undefined;

  start(signal: AbortSignal): Promise<void> {
    this.startSignal = signal;
    if (signal.aborted) return Promise.reject(new Error('abortado'));
    this.running = true;
    return Promise.resolve();
  }

  read(signal: AbortSignal): Promise<ObsReading> {
    this.readSignal = signal;
    if (signal.aborted) return Promise.reject(new Error('abortado'));
    return Promise.resolve(this.next as ObsReading);
  }

  stop(): Promise<void> {
    this.running = false;
    return Promise.resolve();
  }
}

const scenes = {
  Juego: { name: 'la escena del juego', switchable: true },
  'Solo charla': { name: 'la charla' },
  'Charla 2': { name: 'la charla' },
};
const plain = ObsSenseSettingsSchema.parse({ scenes });
const withSource = ObsSenseSettingsSchema.parse({ scenes, shiro_audio_source: 'Voz de Shiro' });

const signal = new AbortController().signal;

function senseWith(next: unknown, settings = withSource): ObsSense {
  const reader = new FakeReader();
  reader.next = next;
  return new ObsSense(settings, reader);
}

describe('ObsSenseSettingsSchema', () => {
  it('sin ajustes mira el puerto de serie, sin escenas ni fuente', () => {
    expect(ObsSenseSettingsSchema.parse({})).toStrictEqual({ port: 4455, scenes: {} });
    expect(parseSensesConfig({}, [obsSenseSpec]).get(obsSenseSpec)).toStrictEqual({
      enabled: false,
      in_context: true,
      every_seconds: 5,
      own: { port: 4455, scenes: {} },
    });
  });

  it('una escena no se puede cambiar si el dueño no lo dice', () => {
    expect(plain.scenes['Solo charla']).toStrictEqual({ name: 'la charla', switchable: false });
    expect(plain.scenes.Juego?.switchable).toBe(true);
  });

  it.each([
    ['una clave que no existe', { host: '10.0.0.2' }],
    ['un puerto que no es un puerto', { port: 0 }],
    ['un puerto con decimales', { port: 4455.5 }],
    ['un puerto demasiado alto', { port: 65_536 }],
    ['un puerto escrito como texto', { port: '4455' }],
    [
      'una escena con un nombre en OBS demasiado largo',
      { scenes: { ['a'.repeat(201)]: { name: 'x' } } },
    ],
    [
      'una escena con un nombre que decir demasiado largo',
      { scenes: { Juego: { name: 'a'.repeat(41) } } },
    ],
    ['una fuente de audio demasiado larga', { shiro_audio_source: 'a'.repeat(201) }],
    ['una escena sin nombre en OBS', { scenes: { ' ': { name: 'la charla' } } }],
    ['una escena con un salto de línea', { scenes: { 'a\nb': { name: 'la charla' } } }],
    ['una escena sin nombre que decir', { scenes: { Juego: { name: ' ' } } }],
    ['un nombre reservado', { scenes: { Juego: { name: 'other' } } }],
    ['el otro nombre reservado', { scenes: { Juego: { name: 'none' } } }],
    ['un ajuste de escena que no existe', { scenes: { Juego: { name: 'x', hidden: true } } }],
    ['una fuente de audio vacía', { shiro_audio_source: '  ' }],
    ['una fuente de audio con un carácter de control', { shiro_audio_source: 'Voz\u0007' }],
  ])('rechaza %s', (_what, raw) => {
    expect(ObsSenseSettingsSchema.safeParse(raw).success).toBe(false);
  });

  it('admite los nombres de OBS con emojis compuestos y recorta el nombre que se dice', () => {
    const parsed = ObsSenseSettingsSchema.parse({
      scenes: { '👨‍💻 Código': { name: ' el código ' } },
      shiro_audio_source: '🎙️ Shiro',
    });
    expect(parsed.scenes['👨‍💻 Código']?.name).toBe('el código');
    expect(parsed.shiro_audio_source).toBe('🎙️ Shiro');
  });

  it(`admite ${String(MAX_SCENES)} escenas y ni una más`, () => {
    const many = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `Escena ${String(index)}`,
          { name: `la ${String(index)}` },
        ]),
      );
    expect(ObsSenseSettingsSchema.safeParse({ scenes: many(MAX_SCENES) }).success).toBe(true);
    expect(ObsSenseSettingsSchema.safeParse({ scenes: many(MAX_SCENES + 1) }).success).toBe(false);
  });
});

describe('ObsSense', () => {
  it('es local y de ámbito público', () => {
    const sense = senseWith({ open: false });
    expect(sense.id).toBe('obs');
    expect(sense.source).toBe('local');
    expect(sense.scope).toBe('public');
  });

  it('declara los nombres que el dueño dio, sin repetir, y no los de OBS', () => {
    expect(senseWith({ open: false }, plain).facts).toStrictEqual({
      streaming: { type: 'boolean' },
      scene: { type: 'enum', values: ['la escena del juego', 'la charla', 'other', 'none'] },
    });
  });

  it('solo declara shiro_muted si el dueño dijo qué fuente mirar', () => {
    expect(Object.keys(senseWith({ open: false }, plain).facts)).not.toContain('shiro_muted');
    expect(senseWith({ open: false }).facts.shiro_muted).toStrictEqual({ type: 'boolean' });
  });

  it('cuenta si emite, la escena con el nombre del dueño y si la fuente está silenciada', async () => {
    const sense = senseWith({ open: true, streaming: true, scene: 'Juego', sourceMuted: true });
    const facts = await sense.read(signal);
    expect(facts).toStrictEqual({
      streaming: true,
      scene: 'la escena del juego',
      shiro_muted: true,
    });
    expect(checkSenseFacts(sense.facts, facts)).toStrictEqual(facts);
  });

  it('una escena que no está en la tabla es «otra», sin su nombre de OBS', async () => {
    for (const scene of ['Secreta', 'juego', 'Juego ', '', '__proto__', 'constructor']) {
      const facts = await senseWith({ open: true, streaming: false, scene }, plain).read(signal);
      expect(facts).toStrictEqual({ streaming: false, scene: 'other' });
    }
  });

  it('con OBS cerrado no emite, no hay escena y la fuente no está silenciada', async () => {
    expect(await senseWith({ open: false }).read(signal)).toStrictEqual({
      streaming: false,
      scene: 'none',
      shiro_muted: false,
    });
    expect(await senseWith({ open: false }, plain).read(signal)).toStrictEqual({
      streaming: false,
      scene: 'none',
    });
  });

  it('sin fuente que mirar no cuenta si está silenciada aunque OBS lo diga', async () => {
    const reading = { open: true, streaming: true, scene: 'Juego', sourceMuted: true };
    expect(await senseWith(reading, plain).read(signal)).toStrictEqual({
      streaming: true,
      scene: 'la escena del juego',
    });
  });

  it('falla si pidió mirar la fuente y OBS no dice si está silenciada', async () => {
    const sense = senseWith({ open: true, streaming: true, scene: 'Juego' });
    await expect(sense.read(signal)).rejects.toThrow('silenciada');
  });

  it.each([
    ['nada', undefined],
    ['una lista', []],
    ['un texto', 'emitiendo'],
    ['sin decir si está abierto', { streaming: true, scene: 'Juego', sourceMuted: false }],
    ['abierto que no es sí o no', { open: 'true', streaming: true, scene: 'Juego' }],
    ['emite que no es sí o no', { open: true, streaming: 1, scene: 'Juego', sourceMuted: false }],
    ['sin escena', { open: true, streaming: true, sourceMuted: false }],
    ['una escena que no es texto', { open: true, streaming: true, scene: 7, sourceMuted: false }],
  ])('falla si OBS da %s', async (_what, reading) => {
    await expect(senseWith(reading).read(signal)).rejects.toThrow('no vale');
  });

  it('no cambia lo que declara si los ajustes cambian después', async () => {
    const settings = ObsSenseSettingsSchema.parse({ scenes: { Juego: { name: 'el juego' } } });
    const reader = new FakeReader();
    const sense = new ObsSense(settings, reader);
    const scene = settings.scenes.Juego;
    if (scene !== undefined) scene.name = 'otra cosa';
    reader.next = { open: true, streaming: true, scene: 'Juego' };
    expect(await sense.read(signal)).toStrictEqual({ streaming: true, scene: 'el juego' });
    expect(sense.facts.scene).toStrictEqual({
      type: 'enum',
      values: ['el juego', 'other', 'none'],
    });
  });

  it('si quien lee falla, la lectura falla con su mismo error', async () => {
    const reader = new FakeReader();
    const failure = new Error('OBS rechazó la contraseña');
    reader.read = () => Promise.reject(failure);
    await expect(new ObsSense(withSource, reader).read(signal)).rejects.toBe(failure);
  });

  it('pasa la señal a quien lee, al arrancar y al leer', async () => {
    const reader = new FakeReader();
    const sense = new ObsSense(withSource, reader);
    const starting = new AbortController().signal;
    const reading = new AbortController().signal;
    await sense.start(starting);
    await sense.read(reading);
    expect(reader.startSignal).toBe(starting);
    expect(reader.readSignal).toBe(reading);
  });
});

let last: FakeReader | undefined;
describeSenseContract('obs', {
  create: () => {
    last = new FakeReader();
    return new ObsSense(withSource, last);
  },
  alive: () => last?.running === true,
});
