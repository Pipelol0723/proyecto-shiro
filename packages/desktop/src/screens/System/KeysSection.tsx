/**
 * KeysSection — las API keys: cuáles hay, qué se pierde sin cada una y un campo
 * para ponerlas **desde la propia app**, sin tocar `.env`. El core-host las
 * guarda en un `secrets.env` y aplican al reiniciar (ADR 0024 §6).
 */

import { useEffect, useState } from 'react';
import type { EventMap, IEventBus, SystemHealthReport } from '@proyecto-shiro/core';
import { StatusMark } from '../../components/Marks';
import { useSecretsSave } from '../../health/useSecretsSave';
import { StatusBadge } from './StatusBadge';
import styles from './SystemScreen.module.css';

/** Un campo del payload `secrets:save`. */
type SecretField = 'anthropic' | 'elevenlabs' | 'gemini';

/** Campos del payload `secrets:save`. Mapea cada secret a su campo. */
const SECRET_FIELD: Record<keyof SystemHealthReport['secrets'], SecretField> = {
  anthropic: 'anthropic',
  elevenlabs: 'elevenlabs',
  gemini: 'gemini',
};

interface SecretRow {
  key: keyof SystemHealthReport['secrets'];
  name: string;
  envVar: string;
  purpose: string;
  degraded: string;
  /** Aviso fijo junto al campo (p. ej. privacidad), visible tenga o no la clave. */
  notice?: string;
}

const SECRETS: readonly SecretRow[] = [
  {
    key: 'anthropic',
    name: 'Anthropic (Claude)',
    envVar: 'ANTHROPIC_API_KEY',
    purpose: 'LLM cloud para respuestas complejas',
    degraded:
      'Sin esta key Shiro usa solo Qwen local, que da respuestas más cortas y a veces vacías.',
  },
  {
    key: 'elevenlabs',
    name: 'ElevenLabs',
    envVar: 'ELEVENLABS_API_KEY',
    purpose: 'Voz neuronal del TTS',
    degraded: 'Sin esta clave, si Gemini falla o no está, hablo con la voz del sistema.',
  },
  {
    key: 'gemini',
    name: 'Google Gemini',
    envVar: 'GEMINI_API_KEY',
    purpose: 'Mi voz de Gemini, cuando está activada.',
    degraded: 'Sin esta clave hablo con ElevenLabs y, si tampoco está, con la voz del sistema.',
    notice:
      'Cuando hablo con esta voz, lo que digo en voz alta se envía a Google. Con una clave del nivel gratuito, Google lo usa para mejorar sus productos; con el de pago, no. No sé de qué nivel es tu clave. Si no quieres eso, usa una del de pago.',
  },
] as const;

export interface KeysSectionProps {
  bus: IEventBus<EventMap>;
  connected: boolean;
  report: SystemHealthReport | null;
  checking: boolean;
  /** Sin reporte y sin respuesta del core-host: no se sabe nada. */
  unreachable: boolean;
}

export function KeysSection({
  bus,
  connected,
  report,
  checking,
  unreachable,
}: KeysSectionProps): JSX.Element {
  const secrets = useSecretsSave(bus, connected);
  // Borradores de las keys que el usuario escribe (no se rellenan nunca
  // con el valor real — solo se conoce la presencia). Key por field.
  const [drafts, setDrafts] = useState<Partial<Record<SecretField, string>>>({});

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

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>API keys</h2>
      <ul className={styles.cards}>
        {SECRETS.map((sec) => {
          const ok = report?.secrets[sec.key] ?? false;
          const field = SECRET_FIELD[sec.key];
          // La clave está, pero la nube la rechazó o no queda cuota (R-296).
          const cloudIssue = ok && sec.key === 'anthropic' ? report?.readiness?.cloud : undefined;
          const keyProblem =
            cloudIssue === 'auth'
              ? 'clave rechazada'
              : cloudIssue === 'quota'
                ? 'sin cuota o saldo'
                : undefined;
          return (
            <li key={sec.key} className={styles.card}>
              <div className={styles.cardHead}>
                <span className={styles.cardName}>{sec.name}</span>
                <StatusBadge
                  ok={ok}
                  checking={report === null && checking}
                  unknown={unreachable}
                  {...(keyProblem !== undefined && { problem: keyProblem })}
                />
              </div>
              <p className={styles.cardPurpose}>{sec.purpose}</p>
              {!ok && report !== null && <p className={styles.degraded}>{sec.degraded}</p>}
              {cloudIssue === 'auth' && (
                <p className={styles.degraded}>
                  La nube rechazó esta clave la última vez que la usé: puede estar mal escrita o
                  caducada. Pega una nueva y guárdala. Mientras tanto uso el modelo local, si está
                  disponible.
                </p>
              )}
              {cloudIssue === 'quota' && (
                <p className={styles.degraded}>
                  La nube dice que esta clave llegó a su límite de uso o que la cuenta no tiene
                  saldo. Mientras tanto uso el modelo local, si está disponible.
                </p>
              )}
              {sec.notice !== undefined && <p className={styles.notice}>{sec.notice}</p>}
              <div className={styles.secretRow}>
                <input
                  type="password"
                  className={styles.secretInput}
                  placeholder={ok ? 'reemplazar key…' : `pega tu ${sec.envVar}`}
                  value={drafts[field] ?? ''}
                  onChange={(e) => {
                    const v = e.currentTarget.value;
                    setDrafts((d) => ({ ...d, [field]: v }));
                  }}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className={styles.secretSave}
                  disabled={secrets.status === 'saving' || (drafts[field] ?? '').trim() === ''}
                  onClick={() => {
                    save(field);
                  }}
                >
                  Guardar
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {secrets.status === 'saved' && secrets.restartRequired && (
        <p className={styles.secretNote}>
          <StatusMark state="ok" /> Guardada. Reinicia Shiro (tray → Salir y reabrir) para
          aplicarla.
        </p>
      )}
      {secrets.status === 'saved' && !secrets.restartRequired && (
        <p className={styles.secretNote}>Sin cambios (la key era la misma o estaba vacía).</p>
      )}
      {secrets.status === 'error' && (
        <p className={styles.secretError}>No se pudo guardar: {secrets.error}</p>
      )}
      <p className={styles.secretHint}>
        Guardo las claves en este equipo y no las cifro yo: dependen del cifrado del disco de tu
        sistema. Lo que digo en voz alta sí se envía a Google o a ElevenLabs. En desarrollo, el{' '}
        <code>.env</code> de la raíz tiene prioridad.
      </p>
    </div>
  );
}
