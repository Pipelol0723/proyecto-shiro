/** Copia un texto y dice, un momento, cómo fue. */

import { useEffect, useState } from 'react';

/** Cuánto se queda dicho cómo fue la copia. */
const COPIED_MS = 2_000;

export interface CopyButtonProps {
  text: string;
  label?: string;
  className?: string | undefined;
}

export function CopyButton({ text, label = 'Copiar', className }: CopyButtonProps): JSX.Element {
  const [outcome, setOutcome] = useState<string | null>(null);
  useEffect(() => {
    if (outcome === null) return;
    const timer = setTimeout(() => {
      setOutcome(null);
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [outcome]);

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      setOutcome('Copiado');
    } catch {
      // Sin permiso, o en una página que no es segura: allí no hay portapapeles.
      setOutcome('No pude copiar');
    }
  }

  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        void copy();
      }}
    >
      {outcome ?? label}
    </button>
  );
}
