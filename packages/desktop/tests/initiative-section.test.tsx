import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';
import {
  InitiativeSection,
  type InitiativeSectionProps,
} from '../src/screens/System/InitiativeSection';

function setup(initiative: InitiativeSectionProps['initiative'], connected = true) {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  const requests: EventMap['initiative:set'][] = [];
  bus.on('initiative:set', (request) => {
    requests.push(request);
  });
  const view = render(
    <InitiativeSection bus={bus} connected={connected} initiative={initiative} />,
  );
  return {
    requests,
    update(next: InitiativeSectionProps['initiative']) {
      view.rerender(<InitiativeSection bus={bus} connected={connected} initiative={next} />);
    },
  };
}

it('ofrece cuatro niveles y marca el que confirmó el servidor', () => {
  setup({ level: 'low', capReached: false });
  const options = within(screen.getByRole('group', { name: 'Nivel de iniciativa' }));
  expect(options.getAllByRole('radio')).toHaveLength(4);
  expect(options.getByRole('radio', { name: 'Apagada', checked: false })).toBeDefined();
  expect(options.getByRole('radio', { name: 'Poca', checked: true })).toBeDefined();
  expect(options.getByRole('radio', { name: 'Normal', checked: false })).toBeDefined();
  expect(options.getByRole('radio', { name: 'Mucha', checked: false })).toBeDefined();
});

it('pide otro nivel y conserva la marca hasta recibir el nivel del servidor', () => {
  const { requests, update } = setup({ level: 'off', capReached: false });
  fireEvent.click(screen.getByRole('radio', { name: 'Normal' }));
  expect(requests).toEqual([{ level: 'normal', userId: 'me' }]);
  expect(screen.getByRole('radio', { name: 'Apagada', checked: true })).toBeDefined();
  expect(screen.getByRole('radio', { name: 'Normal', checked: false })).toBeDefined();
  update({ level: 'normal', capReached: false });
  expect(screen.getByRole('radio', { name: 'Normal', checked: true })).toBeDefined();
});

it('deshabilita todos los niveles sin conexión', () => {
  const { requests } = setup({ level: 'off', capReached: false }, false);
  expect(screen.getAllByRole('radio').every((radio) => radio.matches(':disabled'))).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: 'Poca' }));
  expect(requests).toEqual([]);
  expect(screen.queryByRole('status')).toBeNull();
});

it('espera el primer anuncio y deshabilita el ajuste mientras tanto', () => {
  setup(null);
  expect(screen.getAllByRole('radio').every((radio) => radio.matches(':disabled'))).toBe(true);
  expect(screen.queryByRole('radio', { checked: true })).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Esperando al core-host…');
});

it('avisa del tope solo si el servidor dice que se alcanzó', () => {
  const { update } = setup({ level: 'high', capReached: false });
  expect(screen.queryByRole('status')).toBeNull();
  update({ level: 'high', capReached: true });
  expect(screen.getByRole('status').textContent).toBe(
    'Shiro llegó a su tope de gasto de este mes: no hablará por su cuenta hasta el mes que viene o hasta que subas el tope.',
  );
});
