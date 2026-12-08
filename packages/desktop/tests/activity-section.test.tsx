import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';
import { ActivitySection, type ActivitySectionProps } from '../src/screens/Setup/ActivitySection';

const PUBLIC_NOTICE =
  'Ahora lo que habláis es público: va a una memoria aparte. Shiro no usa tu memoria privada ni tus apuntes, los recordatorios esperan y la memoria no se puede vaciar.';

function setup(activity: ActivitySectionProps['activity'], connected = true) {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  const requests: EventMap['presence:set'][] = [];
  bus.on('presence:set', (request) => {
    requests.push(request);
  });
  const view = render(<ActivitySection bus={bus} connected={connected} activity={activity} />);
  return {
    requests,
    update(next: ActivitySectionProps['activity']) {
      view.rerender(<ActivitySection bus={bus} connected={connected} activity={next} />);
    },
  };
}

it('ofrece tres modos y marca el que confirmó el servidor', () => {
  setup({ mode: 'gaming', scope: 'private' });
  const options = within(screen.getByRole('group', { name: 'Qué estás haciendo' }));
  expect(options.getAllByRole('radio')).toHaveLength(3);
  expect(options.getByRole('radio', { name: 'Nada especial', checked: false })).toBeDefined();
  expect(options.getByRole('radio', { name: 'Jugando', checked: true })).toBeDefined();
  expect(options.getByRole('radio', { name: 'En directo', checked: false })).toBeDefined();
});

it('pide otro modo y conserva la marca hasta que contesta el servidor', () => {
  const { requests, update } = setup({ mode: 'none', scope: 'private' });
  fireEvent.click(screen.getByRole('radio', { name: 'En directo' }));
  expect(requests).toEqual([{ action: 'activity', activity: 'streaming', userId: 'me' }]);
  expect(screen.getByRole('radio', { name: 'Nada especial', checked: true })).toBeDefined();
  expect(screen.getByRole('radio', { name: 'En directo', checked: false })).toBeDefined();
  update({ mode: 'streaming', scope: 'public' });
  expect(screen.getByRole('radio', { name: 'En directo', checked: true })).toBeDefined();
});

it('deshabilita todos los modos sin conexión', () => {
  const { requests } = setup({ mode: 'none', scope: 'private' }, false);
  expect(screen.getAllByRole('radio').every((radio) => radio.matches(':disabled'))).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: 'Jugando' }));
  expect(requests).toEqual([]);
  expect(screen.queryByRole('status')).toBeNull();
});

it('espera el primer anuncio y deshabilita el ajuste mientras tanto', () => {
  setup(null);
  expect(screen.getAllByRole('radio').every((radio) => radio.matches(':disabled'))).toBe(true);
  expect(screen.queryByRole('radio', { checked: true })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Esperando al core-host…');
});

it('dice lo que cambia solo cuando el modo puesto es público', () => {
  const { update } = setup({ mode: 'streaming', scope: 'private' });
  expect(screen.queryByRole('status')).toBeNull();
  update({ mode: 'streaming', scope: 'public' });
  expect(screen.getByRole('status').textContent).toBe(PUBLIC_NOTICE);
});

it('de un modo que no conoce no marca ninguno, pero dice si es público', () => {
  setup({ mode: null, scope: 'public' });
  expect(screen.queryByRole('radio', { checked: true })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe(PUBLIC_NOTICE);
});
