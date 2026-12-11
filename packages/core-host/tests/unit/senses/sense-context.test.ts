import { describe, expect, it, vi } from 'vitest';
import { Logger, type SenseFacts } from '@proyecto-shiro/core';
import {
  createPublicSenseLines,
  createSenseLines,
  describeComputer,
  describeDiscord,
  describeMusic,
  describeObs,
  senseMomentLines,
} from '../../../src/senses/sense-context.js';
import type { SenseReading } from '../../../src/senses/sense-hub.js';

const facts: SenseFacts = {
  active: true,
  idle_minutes: 0,
  program: 'Visual Studio Code',
  kind: 'work',
};

function reading(overrides: Partial<SenseReading> = {}): SenseReading {
  return {
    id: 'computer',
    source: 'local',
    scope: 'private',
    inContext: true,
    status: 'ok',
    facts,
    ...overrides,
  };
}

const silent = (status: 'unknown' | 'failing'): SenseReading => ({
  id: 'computer',
  source: 'local',
  scope: 'private',
  inContext: true,
  status,
});

describe('describeComputer', () => {
  it.each([
    [
      facts,
      'En el equipo del usuario: tiene delante Visual Studio Code (trabajo); está tocando el teclado o el ratón.',
    ],
    [
      { ...facts, kind: 'work', idle_minutes: 12 },
      'En el equipo del usuario: tiene delante Visual Studio Code (trabajo); lleva 12 minutos sin tocar el teclado ni el ratón.',
    ],
    [
      { ...facts, program: 'el navegador', kind: 'other', idle_minutes: 1 },
      'En el equipo del usuario: tiene delante el navegador; lleva 1 minuto sin tocar el teclado ni el ratón.',
    ],
    [
      { ...facts, program: 'other', kind: 'other', idle_minutes: 61 },
      'En el equipo del usuario: tiene delante otro programa; lleva 1 hora sin tocar el teclado ni el ratón.',
    ],
    [
      { ...facts, program: 'LoL', kind: 'game' },
      'En el equipo del usuario: tiene delante LoL (un juego); está tocando el teclado o el ratón.',
    ],
    [
      { ...facts, program: 'none', kind: 'none' },
      'En el equipo del usuario: no tiene ninguna ventana delante; está tocando el teclado o el ratón.',
    ],
    [
      { ...facts, program: 'none', kind: 'none', idle_minutes: 3 },
      'En el equipo del usuario: no tiene ninguna ventana delante; lleva 3 minutos sin tocar el teclado ni el ratón.',
    ],
  ])('cuenta %j', (value, line) => {
    expect(describeComputer(value)).toBe(line);
  });

  it.each([
    ['Zoom', 'call', 'una llamada'],
    ['VLC', 'video', 'vídeo'],
    ['LoL', 'game', 'un juego'],
  ])(
    'con %s delante no cuenta el rato sin tocar el equipo: se usa sin tocarlo',
    (program, kind, label) => {
      expect(describeComputer({ ...facts, program, kind, idle_minutes: 61 })).toBe(
        `En el equipo del usuario: tiene delante ${program} (${label}).`,
      );
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    'con un rato sin tocar que no vale (%s) no dice nada',
    (idle) => {
      expect(describeComputer({ ...facts, idle_minutes: idle })).toBeUndefined();
    },
  );

  it('sin nombre de programa no dice nada', () => {
    expect(describeComputer({ ...facts, program: '' })).toBeUndefined();
  });

  it.each([
    { playing: true },
    { ...facts, program: 7 },
    { ...facts, kind: true },
    { ...facts, idle_minutes: 'mucho' },
  ])('con datos que no son los suyos (%j) no dice nada', (value) => {
    expect(describeComputer(value as SenseFacts)).toBeUndefined();
  });
});

describe('describeMusic', () => {
  it('dice que suena música y en qué reproductor', () => {
    expect(describeMusic({ playing: true, player: 'Spotify' })).toBe(
      'En el equipo del usuario suena música en Spotify.',
    );
  });

  it.each<SenseFacts>([
    { playing: false, player: 'none' },
    { playing: false, player: 'Spotify' },
    { playing: true, player: 'none' },
    { playing: true, player: '' },
    { playing: true, player: 7 },
    { playing: 'true', player: 'Spotify' },
    {},
  ])('con %j no hay línea', (facts) => {
    expect(describeMusic(facts)).toBeUndefined();
  });
});

describe('describeDiscord', () => {
  it('dice que hay una llamada', () => {
    expect(describeDiscord({ in_call: true })).toBe('El usuario está en una llamada de Discord.');
  });

  it.each<SenseFacts>([{ in_call: false }, { in_call: 'true' }, { in_call: 1 }, {}])(
    'con %j no hay línea',
    (facts) => {
      expect(describeDiscord(facts)).toBeUndefined();
    },
  );
});

describe('senseMomentLines', () => {
  it('da una línea por cada sentido que tiene algo que contar, en su orden', () => {
    const lines = senseMomentLines([
      reading(),
      reading({ id: 'music', facts: { playing: true, player: 'Spotify' } }),
      reading({ id: 'discord', facts: { in_call: true } }),
    ]);
    expect(lines).toHaveLength(3);
    expect(lines.slice(1)).toStrictEqual([
      'En el equipo del usuario suena música en Spotify.',
      'El usuario está en una llamada de Discord.',
    ]);
  });

  it('sin música y sin llamada, esos dos sentidos no añaden nada', () => {
    const lines = senseMomentLines([
      reading({ id: 'music', facts: { playing: false, player: 'none' } }),
      reading({ id: 'discord', facts: { in_call: false } }),
    ]);
    expect(lines).toStrictEqual([]);
  });

  it('la música y la llamada tampoco llegan a un modelo con in_context apagado', () => {
    const lines = senseMomentLines([
      reading({ id: 'music', inContext: false, facts: { playing: true, player: 'Spotify' } }),
      reading({ id: 'discord', inContext: false, facts: { in_call: true } }),
    ]);
    expect(lines).toStrictEqual([]);
  });

  it('da la línea de un sentido que contesta', () => {
    expect(senseMomentLines([reading()])).toStrictEqual([describeComputer(facts)]);
  });

  it('con in_context apagado no llega a ningún modelo', () => {
    expect(senseMomentLines([reading({ inContext: false })])).toStrictEqual([]);
  });

  it.each(['unknown', 'failing'] as const)('en %s no hay línea', (status) => {
    expect(senseMomentLines([silent(status)])).toStrictEqual([]);
  });

  it('no usa los datos de una lectura que no está en ok', () => {
    expect(senseMomentLines([{ ...reading(), status: 'failing' }])).toStrictEqual([]);
  });

  it.each(['mail', 'constructor', 'toString', '__proto__'])(
    'un sentido sin quien lo cuente (%s) no llega a ningún modelo',
    (id) => {
      const unknown = reading({ id, facts: { ...facts, secret: 'no debe salir' } });
      expect(senseMomentLines([unknown])).toStrictEqual([]);
    },
  );

  it('una lectura que su sentido no sabe contar no da línea', () => {
    expect(senseMomentLines([reading({ facts: { playing: true } })])).toStrictEqual([]);
  });

  it('sin sentidos no hay líneas', () => {
    expect(senseMomentLines([])).toStrictEqual([]);
  });
});

describe('createSenseLines', () => {
  it('pregunta al objeto de estado cada vez', () => {
    let current = [reading()];
    const lines = createSenseLines({ hub: { all: () => current }, logger: new Logger('error') });
    expect(lines()).toStrictEqual([describeComputer(facts)]);
    current = [];
    expect(lines()).toStrictEqual([]);
  });

  it('con un modo público puesto no da ninguna, y ni pregunta', () => {
    const all = vi.fn(() => [reading()]);
    let hidden = true;
    const lines = createSenseLines({
      hub: { all },
      hidden: () => hidden,
      logger: new Logger('error'),
    });
    expect(lines()).toStrictEqual([]);
    expect(all).not.toHaveBeenCalled();
    hidden = false;
    expect(lines()).toStrictEqual([describeComputer(facts)]);
  });

  it('si falla la pregunta por el modo, tampoco lanza', () => {
    const logger = new Logger('error');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const lines = createSenseLines({
      hub: { all: () => [reading()] },
      hidden: () => {
        throw new Error('sin modo');
      },
      logger,
    });
    expect(lines()).toStrictEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('si algo falla, no lanza: el turno sale sin esas líneas', () => {
    const logger = new Logger('error');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const lines = createSenseLines({
      hub: {
        all: () => {
          throw new Error('sin estado');
        },
      },
      logger,
    });
    expect(lines()).toStrictEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('el sentido de OBS, que es público', () => {
  const live: SenseFacts = { streaming: true, scene: 'la escena del juego' };
  const obs = (overrides: Partial<SenseReading> = {}): SenseReading =>
    reading({ id: 'obs', scope: 'public', facts: live, ...overrides });
  const obsLine = 'El usuario está emitiendo en directo; en la emisión se ve la escena del juego.';

  it('dice que hay directo y qué escena se ve', () => {
    expect(describeObs(live)).toBe(obsLine);
    expect(describeObs({ streaming: true, scene: 'other' })).toBe(
      'El usuario está emitiendo en directo; en la emisión se ve otra escena.',
    );
    expect(describeObs({ streaming: true, scene: 'none' })).toBe(
      'El usuario está emitiendo en directo.',
    );
  });

  it('sin directo, o con datos que no son los suyos, no dice nada', () => {
    expect(describeObs({ streaming: false, scene: 'la escena del juego' })).toBeUndefined();
    expect(describeObs({ streaming: false, scene: 'none' })).toBeUndefined();
    expect(describeObs({ streaming: true })).toBeUndefined();
    expect(describeObs({ streaming: 'sí', scene: 'x' })).toBeUndefined();
    expect(describeObs({ streaming: true, scene: '' })).toBeUndefined();
  });

  it('que la voz esté silenciada no cambia la línea', () => {
    expect(describeObs({ ...live, shiro_muted: true })).toBe(obsLine);
  });

  it('un turno privado lleva sus líneas junto a las de los demás', () => {
    expect(senseMomentLines([reading(), obs()])).toStrictEqual([describeComputer(facts), obsLine]);
  });

  it('un turno público lleva solo las de los sentidos públicos', () => {
    const lines = createPublicSenseLines({
      hub: { all: () => [reading(), obs()] },
      logger: new Logger('error'),
    });
    expect(lines()).toStrictEqual([obsLine]);
    expect(senseMomentLines([reading(), obs()], 'public')).toStrictEqual([obsLine]);
  });

  it('tampoco en un turno público pasa lo que no contesta o lo que el dueño no deja llegar', () => {
    const failing: SenseReading = {
      id: 'obs',
      source: 'local',
      scope: 'public',
      inContext: true,
      status: 'failing',
    };
    expect(senseMomentLines([obs({ inContext: false }), failing], 'public')).toStrictEqual([]);
  });

  it('con un modo público puesto, quien no mira el ámbito de su turno sigue sin recibir ninguna', () => {
    const lines = createSenseLines({
      hub: { all: () => [reading(), obs()] },
      hidden: () => true,
      logger: new Logger('error'),
    });
    expect(lines()).toStrictEqual([]);
  });

  it('si algo falla, las de un turno público tampoco lanzan', () => {
    const logger = new Logger('error');
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const lines = createPublicSenseLines({
      hub: {
        all: () => {
          throw new Error('sin estado');
        },
      },
      logger,
    });
    expect(lines()).toStrictEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });
});
