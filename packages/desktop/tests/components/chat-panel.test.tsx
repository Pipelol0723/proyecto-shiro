import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { turnTrigger, type TriggerKind } from '@proyecto-shiro/core';
import { ChatPanel } from '../../src/screens/Conversation/ChatPanel';

it.each([
  ['greeting', 'por su cuenta', 'Lo dijo por su cuenta, al abrir la app.'],
  ['return', 'por su cuenta', 'Lo dijo por su cuenta, al verte volver.'],
  ['silence', 'por su cuenta', 'Lo dijo por su cuenta, tras un rato de silencio.'],
  ['date', 'por su cuenta', 'Lo dijo por su cuenta, por una fecha que tenía apuntada.'],
  ['topic', 'por su cuenta', 'Lo dijo por su cuenta, para retomar algo que tenía apuntado.'],
  ['opinion', 'por su cuenta', 'Lo dijo por su cuenta, para opinar sobre lo que hablabais.'],
  ['break', 'por su cuenta', 'Lo dijo por su cuenta, para proponerte un descanso.'],
  ['improve', 'por su cuenta', 'Lo dijo por su cuenta, para proponer una mejora de sí misma.'],
  [undefined, 'por su cuenta', 'Lo dijo por su cuenta, sin que le escribieras.'],
  // Un aviso que pidió el dueño no es algo que Shiro dijo por su cuenta (ADR 0036 §7).
  ['reminder', 'recordatorio', 'Un aviso que le pediste.'],
] satisfies [TriggerKind | undefined, string, string][])(
  'etiqueta solo el mensaje propio con disparo %s',
  (kind, label, title) => {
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
    const marker = screen.getByText(label);
    expect(marker.title).toBe(title);
    expect(marker.previousElementSibling?.textContent).toBe('Shiro');
    expect(marker.closest('li')).toBe(screen.getAllByRole('listitem')[0]);
  },
);
