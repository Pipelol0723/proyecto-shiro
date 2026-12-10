import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { describeComputer } from '../src/screens/Setup/sense-copy';
import { SensesSection, type SensesSectionProps } from '../src/screens/Setup/SensesSection';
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
    expect(row.textContent).toContain('✓ en marcha');
    expect(row.textContent).toContain(
      'Tienes delante Visual Studio Code (trabajo). Estás tocando el teclado o el ratón.',
    );
  });

  it('un sentido sin datos todavía enseña solo el estado', () => {
    setup([{ id: 'computer', status: 'unknown' }]);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toBe('El equipo… sin datos todavía');
  });

  it('uno que no funciona dice qué mirar', () => {
    setup([{ id: 'computer', status: 'failing' }]);
    const row = screen.getByRole('listitem');
    expect(row.textContent).toContain('✕ no funciona');
    expect(row.textContent).toContain('Solo funciona en Windows');
  });

  it('con un modo público puesto no enseña lo que sabe, aunque lo tenga', () => {
    setup([computer], { hidden: true });
    expect(screen.getByText(/Con un modo público puesto no se enseña lo que saben/)).toBeDefined();
    const row = screen.getByRole('listitem');
    expect(row.textContent).toBe('El equipo✓ en marcha');
    expect(document.body.textContent).not.toContain('Visual Studio Code');
  });

  it('de un sentido que no conoce enseña el estado y no los datos', () => {
    setup([
      { id: 'mail', status: 'ok', facts: { unread: 3 } },
      { id: 'lights', status: 'failing' },
    ]);
    const [mail, lights] = screen.getAllByRole('listitem');
    expect(mail?.textContent).toBe('mail✓ en marcha');
    expect(lights?.textContent).toBe('lightsNo se puede leer ahora mismo.✕ no funciona');
  });

  it('unos datos del equipo que no entiende no se pintan', () => {
    setup([{ id: 'computer', status: 'ok', facts: { program: 7 } }]);
    expect(screen.getByRole('listitem').textContent).toBe('El equipo✓ en marcha');
  });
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
});
