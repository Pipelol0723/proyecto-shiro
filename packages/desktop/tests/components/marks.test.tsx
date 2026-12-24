import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BrandMark, BusyMark, StatusMark } from '../../src/components/Marks';
import { MarkBadge } from '../../src/screens/System/MarkBadge';

describe('los cuadrados', () => {
  it.each(['ok', 'partial', 'down', 'unknown'] as const)(
    'el de «%s» dice su estado y un lector de pantalla no lo lee',
    (state) => {
      const mark = render(<StatusMark state={state} />).container.firstElementChild;
      expect(mark?.getAttribute('data-mark')).toBe(state);
      expect(mark?.getAttribute('aria-hidden')).toBe('true');
      expect(mark?.textContent).toBe('');
      expect(mark?.className).not.toContain('undefined');
    },
  );

  it.each([
    ['en curso', BusyMark, 'busy'],
    ['la marca', BrandMark, 'brand'],
  ] as const)('%s: tres cuadrados, sin texto y fuera del lector de pantalla', (_name, Mark, id) => {
    const row = render(<Mark />).container.firstElementChild;
    expect(row?.getAttribute('data-mark')).toBe(id);
    expect(row?.getAttribute('aria-hidden')).toBe('true');
    expect(row?.children).toHaveLength(3);
    expect(row?.textContent).toBe('');
  });
});

describe('MarkBadge', () => {
  it.each(['ok', 'partial', 'down', 'unknown'] as const)(
    'en «%s» lleva su cuadrado y el texto',
    (state) => {
      const badge = render(<MarkBadge state={state}>en marcha</MarkBadge>).container
        .firstElementChild;
      expect(badge?.getAttribute('data-state')).toBe(state);
      expect(badge?.className).not.toContain('undefined');
      expect(badge?.textContent).toBe('en marcha');
      expect(badge?.querySelector('[data-mark]')?.getAttribute('data-mark')).toBe(state);
    },
  );

  it('en curso lleva los tres cuadrados', () => {
    const { container } = render(<MarkBadge state="busy">conectando</MarkBadge>);
    expect(container.querySelector('[data-mark]')?.getAttribute('data-mark')).toBe('busy');
    expect(container.textContent).toBe('conectando');
  });
});
