import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { turnTrigger, type TriggerKind } from '@proyecto-shiro/core';
import { ChatPanel } from '../../src/screens/Conversation/ChatPanel';

it.each([
  ['greeting', 'Lo dijo por su cuenta, al abrir la app.'],
  ['return', 'Lo dijo por su cuenta, al verte volver.'],
  ['silence', 'Lo dijo por su cuenta, tras un rato de silencio.'],
  [undefined, 'Lo dijo por su cuenta, sin que le escribieras.'],
] satisfies [TriggerKind | undefined, string][])(
  'etiqueta solo el mensaje propio con disparo %s',
  (kind, title) => {
    const timestamp = '2026-12-05T12:00:00.000Z';
    render(
      <ChatPanel
        open
        onToggle={vi.fn()}
        history={[
          {
            role: 'shiro',
            origin: 'shiro',
            text: 'Hola',
            timestamp,
            ...(kind !== undefined ? { trigger: turnTrigger(kind) } : {}),
          },
          { role: 'shiro', origin: 'user', text: 'Bien, ¿y tú?', timestamp },
          { role: 'user', text: 'Todo bien', timestamp },
        ]}
      />,
    );
    const marker = screen.getByText('por su cuenta');
    expect(marker.title).toBe(title);
    expect(marker.previousElementSibling?.textContent).toBe('Shiro');
    expect(marker.closest('li')).toBe(screen.getAllByRole('listitem')[0]);
  },
);
