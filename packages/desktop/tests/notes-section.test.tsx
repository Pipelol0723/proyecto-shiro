import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type Note,
} from '@proyecto-shiro/core';
import { NotesSection, type NotesSectionProps } from '../src/screens/System/NotesSection';

function makeNote(text: string, fields: Partial<Note> = {}): Note {
  return {
    id: text,
    text,
    kind: 'topic',
    state: 'open',
    yearly: false,
    importance: 'normal',
    sourceIds: [],
    createdAt: '2026-12-08T10:00:00.000Z',
    updatedAt: '2026-12-08T10:00:00.000Z',
    raiseCount: 0,
    ...fields,
  };
}

function setup(notes: NotesSectionProps['notes'], connected = true, hidden = false) {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  const requests: EventMap['notes:delete'][] = [];
  bus.on('notes:delete', (request) => {
    requests.push(request);
  });
  const now = () => new Date(2026, 11, 10, 12);
  const view = render(
    <NotesSection bus={bus} connected={connected} notes={notes} hidden={hidden} now={now} />,
  );
  return {
    requests,
    update(next: NotesSectionProps['notes']) {
      view.rerender(
        <NotesSection bus={bus} connected={connected} notes={next} hidden={hidden} now={now} />,
      );
    },
  };
}

it('avisa que espera al core-host antes del primer anuncio', () => {
  setup(null);
  expect(screen.getByRole('status').textContent).toBe('Esperando al core-host…');
  expect(screen.queryByText('No hay apuntes abiertos.')).toBeNull();
});

it('avisa cuando el servidor anuncia una lista vacía', () => {
  setup([]);
  expect(screen.getByText('No hay apuntes abiertos.')).toBeDefined();
  expect(screen.queryByRole('list')).toBeNull();
});

it('ordena fechas por su próxima ocurrencia y luego temas por su último cambio', () => {
  const notes = [
    makeNote('Tema antiguo', { updatedAt: '2026-12-01T10:00:00.000Z' }),
    makeNote('Cumpleaños', { kind: 'date', yearly: true, dueOn: '2024-03-05' }),
    makeNote('Cita', { kind: 'date', dueOn: '2026-12-12' }),
    makeNote('Tema reciente'),
    makeNote('Examen', { kind: 'date', dueOn: '2026-12-11' }),
  ];
  setup(notes);

  expect(screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(
    ['Examen', 'Cita', 'Cumpleaños', 'Tema reciente', 'Tema antiguo'].map(
      (text) => `Borrar el apunte: ${text}`,
    ),
  );
  expect(notes[0]?.text).toBe('Tema antiguo');
});

it('describe las fechas, las repeticiones anuales y los temas aplazados', () => {
  setup([
    makeNote('Examen', { kind: 'date', dueOn: '2026-12-11' }),
    makeNote('Cumpleaños', { kind: 'date', yearly: true, dueOn: '2024-03-05' }),
    makeNote('Voz nueva'),
    makeNote('Vacaciones', { dueOn: '2026-12-20' }),
    makeNote('Día pasado', { dueOn: '2026-12-09' }),
  ]);

  expect(screen.getByText('Fecha · 11 de diciembre de 2026')).toBeDefined();
  expect(screen.getByText('Fecha · 5 de marzo, cada año')).toBeDefined();
  expect(screen.getByText('Tema · no antes del 20 de diciembre de 2026')).toBeDefined();
  expect(screen.getByText('Voz nueva').querySelector('span')?.textContent).toBe('Tema');
  expect(screen.getByText('Día pasado').querySelector('span')?.textContent).toBe('Tema');
});

it('pide el borrado y conserva el apunte hasta que llega otra lista', async () => {
  const note = makeNote('Voz nueva', { id: 'n1' });
  const { requests, update } = setup([note]);
  const button = screen.getByRole('button', { name: 'Borrar el apunte: Voz nueva' });
  fireEvent.click(button);

  await waitFor(() => expect(requests).toEqual([{ id: 'n1', userId: 'me' }]));
  expect(screen.getByText('Voz nueva')).toBeDefined();
  expect(button.matches(':disabled')).toBe(true);
  expect(button.textContent).toBe('Borrando…');

  update([]);
  expect(screen.queryByText('Voz nueva')).toBeNull();
});

it('olvida el borrado pendiente con una lista nueva que aún contiene el apunte', () => {
  const note = makeNote('Voz nueva');
  const { update } = setup([note]);
  const button = screen.getByRole('button', { name: 'Borrar el apunte: Voz nueva' });
  fireEvent.click(button);

  update([note]);
  expect(button.matches(':disabled')).toBe(false);
  expect(button.textContent).toBe('Borrar');
});

it('desactiva los botones de borrado si no hay conexión', () => {
  setup([makeNote('Voz nueva')], false);
  expect(
    screen.getByRole('button', { name: 'Borrar el apunte: Voz nueva' }).matches(':disabled'),
  ).toBe(true);
});

it('con un modo público dice que los apuntes siguen guardados, no que no hay', () => {
  setup([], true, true);
  expect(
    screen.getByText(
      'Con un modo público puesto los apuntes no se enseñan. Siguen guardados y vuelven al quitarlo.',
    ),
  ).toBeDefined();
  expect(screen.queryByText('No hay apuntes abiertos.')).toBeNull();
});

it('con un modo público no enseña los apuntes que ya tenía listados', () => {
  setup([makeNote('Tema privado')], true, true);
  expect(screen.queryByRole('list')).toBeNull();
  expect(screen.queryByText('Tema privado')).toBeNull();
  expect(screen.queryByRole('button', { name: /Borrar el apunte/ })).toBeNull();
});
