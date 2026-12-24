/**
 * useKeyDrafts — lo que el usuario va escribiendo en las claves de Sistema y el
 * guardado en curso.
 *
 * Lo llama la pantalla y no el apartado: así una clave a medio escribir, o la
 * que se está guardando, no se pierde al mirar otro apartado.
 */

import { useEffect, useState } from 'react';
import type { useSecretsSave } from '../../health/useSecretsSave';

/** Un campo del payload `secrets:save`. */
export type SecretField = 'anthropic' | 'elevenlabs' | 'gemini';

export type Secrets = ReturnType<typeof useSecretsSave>;

export interface KeyDrafts {
  drafts: Partial<Record<SecretField, string>>;
  write: (field: SecretField, value: string) => void;
  save: (field: SecretField) => void;
}

export function useKeyDrafts(secrets: Secrets): KeyDrafts {
  // Borradores de las keys que el usuario escribe (no se rellenan nunca
  // con el valor real — solo se conoce la presencia). Key por field.
  const [drafts, setDrafts] = useState<KeyDrafts['drafts']>({});

  // La clave que se está guardando. Su borrador se vacía cuando el core-host
  // confirma, no antes: si el guardado falla, lo escrito sigue en el campo y
  // no hay que volver a pegarlo (R-307).
  //
  // Se recuerda también el valor enviado: el campo no se bloquea mientras se
  // guarda, y lo que se escriba entre tanto tampoco se borra.
  const [saving, setSaving] = useState<{ field: SecretField; value: string } | null>(null);

  const save = (field: SecretField): void => {
    const value = drafts[field] ?? '';
    secrets.save({ [field]: value });
    setSaving({ field, value });
  };

  const saveStatus = secrets.status;
  useEffect(() => {
    if (saving === null) return;
    if (saveStatus === 'saved') {
      setDrafts((d) => (d[saving.field] === saving.value ? { ...d, [saving.field]: '' } : d));
      setSaving(null);
    } else if (saveStatus === 'error') {
      setSaving(null);
    }
  }, [saveStatus, saving]);

  const write = (field: SecretField, value: string): void => {
    setDrafts((d) => ({ ...d, [field]: value }));
  };

  return { drafts, write, save };
}
