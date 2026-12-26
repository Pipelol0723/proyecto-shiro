import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';
import { ActivitySection, type ActivitySectionProps } from '../src/screens/System/ActivitySection';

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
    update(next: ActivitySectionProps['activity'], nextConnected = connected) {
      view.rerender(<ActivitySection bus={bus} connected={nextConnected} activity={next} />);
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

it('con un modo público, cambiar de modo pide confirmación antes de pedirlo', () => {
  const { requests } = setup({ mode: 'streaming', scope: 'public' });
  fireEvent.click(screen.getByRole('radio', { name: 'Nada especial' }));
  expect(requests).toEqual([]);
  expect(screen.getByRole('radio', { name: 'En directo', checked: true })).toBeDefined();
  const dialog = within(screen.getByRole('alertdialog', { name: 'Vas a quitar «En directo».' }));
  expect(dialog.getByText(/tu conversación privada vuelve a la pantalla/)).toBeDefined();
  // El foco va a lo que no cambia nada.
  expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Cancelar' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Cambiar a «Nada especial»' }));
  expect(requests).toEqual([{ action: 'activity', activity: 'none', userId: 'me' }]);
  expect(screen.queryByRole('alertdialog')).toBeNull();
});

it('cancelar la confirmación, o cerrarla con Escape, no pide nada', () => {
  const { requests } = setup({ mode: 'streaming', scope: 'public' });
  fireEvent.click(screen.getByRole('radio', { name: 'Jugando' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  fireEvent.click(screen.getByRole('radio', { name: 'Nada especial' }));
  fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(requests).toEqual([]);
  expect(screen.getByRole('radio', { name: 'En directo', checked: true })).toBeDefined();
});

it('la confirmación se retira si el servidor anuncia otra cosa, y no vuelve sola', () => {
  const { requests, update } = setup({ mode: 'streaming', scope: 'public' });
  fireEvent.click(screen.getByRole('radio', { name: 'Nada especial' }));
  expect(screen.getByRole('alertdialog')).toBeDefined();
  update({ mode: 'none', scope: 'private' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  update({ mode: 'streaming', scope: 'public' });
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(requests).toEqual([]);
});

it('de un modo público que no conoce también pregunta antes de quitarlo', () => {
  const { requests } = setup({ mode: null, scope: 'public' });
  fireEvent.click(screen.getByRole('radio', { name: 'Jugando' }));
  expect(requests).toEqual([]);
  const dialog = within(screen.getByRole('alertdialog', { name: 'Vas a quitar el modo público.' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Cambiar a «Jugando»' }));
  expect(requests).toEqual([{ action: 'activity', activity: 'gaming', userId: 'me' }]);
});

it('con la confirmación abierta, elegir otra opción cambia el destino y devuelve el foco a «Cancelar»', () => {
  const { requests } = setup({ mode: 'streaming', scope: 'public' });
  fireEvent.click(screen.getByRole('radio', { name: 'Nada especial' }));
  const gaming = screen.getByRole('radio', { name: 'Jugando' });
  // Un clic de verdad deja el foco en la opción.
  gaming.focus();
  fireEvent.click(gaming);
  const dialog = within(screen.getByRole('alertdialog'));
  expect(document.activeElement).toBe(dialog.getByRole('button', { name: 'Cancelar' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Cambiar a «Jugando»' }));
  expect(requests).toEqual([{ action: 'activity', activity: 'gaming', userId: 'me' }]);
});

it('al cerrar la confirmación, el foco vuelve a la opción que la abrió', () => {
  setup({ mode: 'streaming', scope: 'public' });
  const none = screen.getByRole('radio', { name: 'Nada especial' });
  fireEvent.click(none);
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(document.activeElement).toBe(none);
});

it('la confirmación se olvida si se cae la conexión, y no reaparece al volver', () => {
  const activity: ActivitySectionProps['activity'] = { mode: 'streaming', scope: 'public' };
  const { requests, update } = setup(activity);
  fireEvent.click(screen.getByRole('radio', { name: 'Nada especial' }));
  update(activity, false);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  // El mismo anuncio: el servidor no dijo nada nuevo al reconectar.
  update(activity, true);
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(requests).toEqual([]);
});
