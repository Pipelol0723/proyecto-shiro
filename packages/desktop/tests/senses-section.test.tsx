import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  describeComputer,
  describeDiscord,
  describeMusic,
  describeObs,
} from '../src/screens/System/sense-copy';
import { SensesSection, type SensesSectionProps } from '../src/screens/System/SensesSection';
import type { SenseReport } from '../src/state/sense-report';

const facts = { active: true, idle_minutes: 0, program: 'Visual Studio Code', kind: 'work' };
const computer: SenseReport = { id: 'computer', status: 'ok', facts };

function setup(senses: SenseReport[], props: Partial<SensesSectionProps> = {}) {
  render(<SensesSection connected senses={senses} {...props} />);
}

describe('SensesSection', () => {
  it('sin conexión espera al core-host y no dice que no hay sentidos', () => {
    setup([], { connected: false });
    expect(screen.getByRole('status').textContent).toBe('Esperando al core-host…');
    expect(screen.queryByText('No hay ningún sentido encendido.')).toBeNull();
  });

  it('conectada y sin anuncios dice que no hay ninguno encendido', () => {
    setup([]);
    expect(screen.getByText('No hay ningún sentido encendido.')).toBeDefined();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('enseña el sentido del equipo con su estado y lo que sabe', () => {
    setup([computer]);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('El equipo');
    expect(row.textContent).toContain('en marcha');
    expect(row.textContent).toContain(
      'Tienes delante Visual Studio Code (trabajo). Estás tocando el teclado o el ratón.',
    );
  });

  it('un sentido sin datos todavía enseña solo el estado', () => {
    setup([{ id: 'computer', status: 'unknown' }]);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toBe('El equiposin datos todavía');
  });

  it('uno que no funciona dice qué mirar', () => {
    setup([{ id: 'computer', status: 'failing' }]);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('no funciona');
    expect(row.textContent).toContain('Solo funciona en Windows');
  });

  it('con un modo público puesto no enseña lo que sabe, aunque lo tenga', () => {
    setup([computer], { hidden: true });
    expect(screen.getByText(/Con un modo público puesto no se enseña lo que saben/)).toBeDefined();
    const row = screen.getByRole('listitem');
    expect(row.textContent).toBe('El equipoen marcha');
    expect(document.body.textContent).not.toContain('Visual Studio Code');
  });

  it('de un sentido que no conoce enseña el estado y no los datos', () => {
    setup([
      { id: 'mail', status: 'ok', facts: { unread: 3 } },
      { id: 'lights', status: 'failing' },
    ]);
    const [mail, lights] = screen.getAllByRole('listitem');
    expect(mail?.textContent).toBe('mailen marcha');
    expect(lights?.textContent).toBe('lightsNo se puede leer ahora mismo.no funciona');
  });

  it('unos datos del equipo que no entiende no se pintan', () => {
    setup([{ id: 'computer', status: 'ok', facts: { program: 7 } }]);
    expect(screen.getByRole('listitem').textContent).toBe('El equipoen marcha');
  });
});

describe('los sentidos de la música y de Discord en la sección', () => {
  it('enseña cada uno con su nombre, su estado y lo que sabe, en el orden en que llegan', () => {
    setup([
      computer,
      { id: 'music', status: 'ok', facts: { playing: true, player: 'Spotify' } },
      { id: 'discord', status: 'ok', facts: { in_call: true } },
    ]);
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows).toHaveLength(3);
    expect(rows[1]).toBe('La músicaSuena música en Spotify.en marcha');
    expect(rows[2]).toBe('DiscordEstás en una llamada de Discord.en marcha');
  });

  it('sin música y sin llamada lo dice, en vez de callar', () => {
    setup([
      { id: 'music', status: 'ok', facts: { playing: false, player: 'none' } },
      { id: 'discord', status: 'ok', facts: { in_call: false } },
    ]);
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows[0]).toContain('No suena música.');
    expect(rows[1]).toContain('No estás en ninguna llamada de Discord.');
  });

  it.each(['music', 'discord'])('si %s no funciona dice qué mirar', (id) => {
    setup([{ id, status: 'failing' }]);
    expect(screen.getByRole('listitem').textContent).toContain('Solo funciona en Windows');
  });

  it('con un modo público puesto no enseña ni la música ni la llamada', () => {
    setup(
      [
        { id: 'music', status: 'ok', facts: { playing: true, player: 'Spotify' } },
        { id: 'discord', status: 'ok', facts: { in_call: true } },
      ],
      { hidden: true },
    );
    expect(document.body.textContent).not.toContain('Spotify');
    expect(document.body.textContent).not.toContain('llamada');
  });
});

describe('el sentido de OBS en la sección', () => {
  const obs: SenseReport = {
    id: 'obs',
    status: 'ok',
    facts: { streaming: true, scene: 'la escena del juego' },
  };

  it('enseña si emites y qué escena se ve', () => {
    setup([obs]);
    expect(screen.getByRole('listitem').textContent).toBe(
      'OBSEstás emitiendo. Se ve la escena del juego.en marcha',
    );
  });

  it('con un modo público puesto lo sigue enseñando, y lo del equipo no', () => {
    setup([computer, obs], { hidden: true });
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows[0]).toBe('El equipoen marcha');
    expect(rows[1]).toContain('Estás emitiendo. Se ve la escena del juego.');
    expect(screen.getByText(/no se enseña lo que saben los sentidos privados/)).toBeDefined();
  });

  it('un sentido que la app no conoce cuenta como privado', () => {
    setup([{ id: 'olfato', status: 'ok', facts: { smell: 'café' } }, obs], { hidden: true });
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows[0]).not.toContain('café');
    expect(screen.getByText(/no se enseña lo que saben los sentidos privados/)).toBeDefined();
  });

  it('si es el único encendido, con un modo público no hay nada que avisar', () => {
    setup([obs], { hidden: true });
    expect(screen.queryByText(/no se enseña lo que saben/)).toBeNull();
  });

  it('si no funciona dice qué mirar en OBS', () => {
    setup([{ id: 'obs', status: 'failing' }]);
    const row = screen.getByRole('listitem').textContent;
    expect(row).toContain('la contraseña del servidor WebSocket de OBS');
    expect(row).not.toContain('Solo funciona en Windows');
  });
});

describe('describeObs', () => {
  it.each([
    [{ streaming: true, scene: 'la charla' }, 'Estás emitiendo. Se ve la charla.'],
    [
      { streaming: true, scene: 'other' },
      'Estás emitiendo. Se ve una escena que no está en tu tabla.',
    ],
    [{ streaming: true, scene: 'none' }, 'Estás emitiendo.'],
    [{ streaming: false, scene: 'la charla' }, 'No estás emitiendo. En OBS está puesta la charla.'],
    // OBS cerrado: ni directo ni escena.
    [{ streaming: false, scene: 'none' }, 'No estás emitiendo.'],
    [{ streaming: false, scene: 'none', shiro_muted: false }, 'No estás emitiendo.'],
    [
      { streaming: true, scene: 'la charla', shiro_muted: true },
      'Estás emitiendo. Se ve la charla. La voz de Shiro está silenciada en OBS.',
    ],
  ])('con %j dice «%s»', (facts, text) => {
    expect(describeObs(facts)).toBe(text);
  });

  it.each<Record<string, boolean | number | string>>([
    {},
    { streaming: 'true', scene: 'la charla' },
    { streaming: true },
    { streaming: true, scene: '' },
    { streaming: true, scene: 3 },
    { streaming: true, scene: 'la charla', shiro_muted: 'no' },
  ])('con %j no dice nada', (facts) => {
    expect(describeObs(facts)).toBeUndefined();
  });
});

describe('describeMusic', () => {
  it('dice el reproductor que suena', () => {
    expect(describeMusic({ playing: true, player: 'el navegador' })).toBe(
      'Suena música en el navegador.',
    );
  });

  it('sin música lo dice, tenga el reproductor que tenga', () => {
    expect(describeMusic({ playing: false, player: 'none' })).toBe('No suena música.');
    expect(describeMusic({ playing: false, player: 'Spotify' })).toBe('No suena música.');
  });

  it.each<Record<string, boolean | number | string>>([
    {},
    { playing: 'true', player: 'Spotify' },
    { playing: 1, player: 'Spotify' },
    { playing: true, player: 'none' },
    { playing: true, player: '' },
    { playing: true, player: 3 },
    { playing: true },
  ])('con %j no dice nada', (facts) => {
    expect(describeMusic(facts)).toBeUndefined();
  });
});

describe('describeDiscord', () => {
  it('dice si hay una llamada o no', () => {
    expect(describeDiscord({ in_call: true })).toBe('Estás en una llamada de Discord.');
    expect(describeDiscord({ in_call: false })).toBe('No estás en ninguna llamada de Discord.');
  });

  it.each<Record<string, boolean | number | string>>([{}, { in_call: 1 }, { in_call: 'true' }])(
    'con %j no dice nada',
    (facts) => {
      expect(describeDiscord(facts)).toBeUndefined();
    },
  );
});

describe('describeComputer', () => {
  it.each([
    [{ ...facts, idle_minutes: 1 }, 'Llevas 1 minuto sin tocar el teclado ni el ratón.'],
    [{ ...facts, idle_minutes: 12 }, 'Llevas 12 minutos sin tocar el teclado ni el ratón.'],
    [{ ...facts, idle_minutes: 60 }, 'Llevas 1 hora sin tocar el teclado ni el ratón.'],
    [
      { ...facts, idle_minutes: 135 },
      'Llevas 2 horas y 15 minutos sin tocar el teclado ni el ratón.',
    ],
  ])('cuenta el rato sin tocar el equipo: %j', (value, idle) => {
    expect(describeComputer(value)).toBe(`Tienes delante Visual Studio Code (trabajo). ${idle}`);
  });

  it.each([
    [
      { ...facts, program: 'other', kind: 'other' },
      'Tienes delante un programa que no está en tu tabla.',
    ],
    [{ ...facts, program: 'none', kind: 'other' }, 'No tienes ninguna ventana delante.'],
    [{ ...facts, program: 'Zoom', kind: 'call' }, 'Tienes delante Zoom (una llamada).'],
    [{ ...facts, program: 'Chrome', kind: 'other' }, 'Tienes delante Chrome.'],
    // Una clase que esta app no conoce no se pinta: no es un texto del dueño.
    [{ ...facts, program: 'Chrome', kind: 'constructor' }, 'Tienes delante Chrome.'],
  ])('cuenta qué hay delante: %j', (value, front) => {
    expect(describeComputer(value)).toBe(`${front} Estás tocando el teclado o el ratón.`);
  });

  // Lo mismo que el servidor le cuenta al modelo: con estas clases delante,
  // un rato sin tocar el equipo no quiere decir que te hayas ido.
  it.each([
    [{ ...facts, program: 'Zoom', kind: 'call', idle_minutes: 40 }, 'Zoom (una llamada)'],
    [{ ...facts, program: 'VLC', kind: 'video', idle_minutes: 90 }, 'VLC (vídeo)'],
    [{ ...facts, program: 'Celeste', kind: 'game', idle_minutes: 5 }, 'Celeste (un juego)'],
  ])('con una llamada, un vídeo o un juego no cuenta el rato: %j', (value, front) => {
    expect(describeComputer(value)).toBe(`Tienes delante ${front}.`);
  });

  it.each([
    { ...facts, program: '' },
    { ...facts, program: 7 },
    { ...facts, idle_minutes: -1 },
    { ...facts, idle_minutes: 'mucho' },
    { ...facts, idle_minutes: Number.NaN },
    { ...facts, idle_minutes: Number.POSITIVE_INFINITY },
    { ...facts, idle_minutes: 1e12 },
    {},
  ])('con unos datos que no valen no dice nada: %j', (value) => {
    expect(describeComputer(value)).toBeUndefined();
  });
  it.each([
    ['ok', 'ok'],
    ['unknown', 'unknown'],
    ['failing', 'down'],
  ] as const)('con el sentido en %s el cuadrado es el de «%s»', (status, mark) => {
    setup([{ id: 'computer', status }]);
    expect(document.querySelector('[data-state]')?.getAttribute('data-state')).toBe(mark);
  });
});
