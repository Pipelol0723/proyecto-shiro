import { act, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { EventBus, InProcessTransport, Logger, type EventMap } from '@proyecto-shiro/core';
import { BusProvider } from '../../src/bus-context';
import { CompanionProvider } from '../../src/state/companion-context';
import { ActivityChip } from '../../src/components/Activity';

function renderChip() {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error'),
    transports: [new InProcessTransport()],
  });
  const { container } = render(
    <BusProvider bus={bus}>
      <CompanionProvider>
        <ActivityChip />
      </CompanionProvider>
    </BusProvider>,
  );
  return {
    container,
    announce: (activity: unknown, scope: EventMap['presence:changed']['scope']) =>
      act(async () => {
        await bus.emit('presence:changed', {
          state: 'awake',
          activity: activity as EventMap['presence:changed']['activity'],
          reason: 'activity',
          scope,
          userId: 'me',
        });
      }),
    obs: (status: EventMap['sense:changed']['status'], streaming?: boolean) =>
      act(async () => {
        await bus.emit('sense:changed', {
          id: 'obs',
          status,
          ...(streaming === undefined ? {} : { facts: { streaming, scene: 'none' } }),
          userId: 'me',
        });
      }),
  };
}

it('no pinta nada sin modo', async () => {
  const { container, announce } = renderChip();
  expect(container.textContent).toBe('');
  await announce('none', 'private');
  expect(container.textContent).toBe('');
});

it('dice que el dueño está jugando', async () => {
  const { announce } = renderChip();
  await announce('gaming', 'private');
  expect(screen.getByRole('status').textContent).toBe('Jugando');
});

it('con un modo público lo dice junto al modo', async () => {
  const { announce } = renderChip();
  await announce('streaming', 'public');
  const chip = screen.getByRole('status');
  expect(chip.textContent).toBe('En directo · público');
  expect(chip.getAttribute('title')).toContain('memoria aparte');
});

it('un modo público que este cliente no conoce se anuncia igual', async () => {
  const { announce } = renderChip();
  await announce('nadando', 'public');
  expect(screen.getByRole('status').textContent).toBe('Modo público');
});

it('si OBS emite y el modo no es público, lo avisa con un texto fijo', async () => {
  const { announce, obs } = renderChip();
  await announce('none', 'private');
  await obs('ok', true);
  const chip = screen.getByRole('status');
  expect(chip.textContent).toBe('OBS emite · modo privado');
  expect(chip.getAttribute('title')).toContain('no hay un modo público puesto');

  await announce('gaming', 'private');
  expect(screen.getByRole('status').textContent).toBe('Jugando · OBS emite · modo privado');
});

it('con un modo privado puesto, el aviso de OBS no quita la explicación del modo', async () => {
  const { announce, obs } = renderChip();
  await announce('streaming', 'private');
  await obs('ok', true);
  const chip = screen.getByRole('status');
  expect(chip.textContent).toBe('En directo · OBS emite · modo privado');
  expect(chip.getAttribute('title')).toContain('no empieza a hablar por su cuenta');
  expect(chip.getAttribute('title')).toContain('no hay un modo público puesto');
});

it('con un modo público puesto, que OBS emita no cambia la etiqueta', async () => {
  const { announce, obs } = renderChip();
  await announce('streaming', 'public');
  await obs('ok', true);
  const chip = screen.getByRole('status');
  expect(chip.textContent).toBe('En directo · público');
  expect(chip.getAttribute('title')).toContain('memoria aparte');
});

it('si OBS deja de emitir, o deja de leerse, el aviso se quita', async () => {
  const { container, announce, obs } = renderChip();
  await announce('none', 'private');
  await obs('ok', true);
  await obs('ok', false);
  expect(container.textContent).toBe('');

  await obs('ok', true);
  await obs('failing');
  expect(container.textContent).toBe('');
});
