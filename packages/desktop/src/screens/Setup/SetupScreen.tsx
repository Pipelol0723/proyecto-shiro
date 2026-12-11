/**
 * SetupScreen — wizard de salud del sistema + referencia de atajos.
 *
 * Muestra en vivo el estado de los servicios externos (Ollama, Letta,
 * Whisper) y la presencia de las API keys, con el comando exacto para
 * levantar lo que falte. El chequeo lo hace el core-host server-side y
 * lo emite por `system:health` (ADR 0024 §6); este componente solo lo
 * renderiza vía `useSystemHealth`.
 *
 * Shiro funciona en **modo degradado** si falta algo: cada fila explica
 * qué se pierde. Las API keys se pueden **introducir desde la propia app**
 * (sin tocar `.env`): el core-host las persiste en un `secrets.env` y
 * aplican al reiniciar (ADR 0024 §6).
 */

import { useEffect, useState } from 'react';
import type { ServiceStatus, SystemHealthReport } from '@proyecto-shiro/core';
import { useBus } from '../../use-bus';
import { useConnectionState } from '../../connection/use-connection';
import { useDisconnectedFor } from '../../connection/use-disconnected-for';
import { useSystemHealth } from '../../health/useSystemHealth';
import { useSecretsSave } from '../../health/useSecretsSave';
import { useCompanion } from '../../state/use-companion';
import { ActivitySection } from './ActivitySection';
import { InitiativeSection } from './InitiativeSection';
import { LiveSection } from './LiveSection';
import { MemorySection } from './MemorySection';
import { NotesSection } from './NotesSection';
import { NoticesSection } from './NoticesSection';
import { SensesSection } from './SensesSection';
import styles from './SetupScreen.module.css';

/** Un campo del payload `secrets:save`. */
type SecretField = 'anthropic' | 'elevenlabs' | 'gemini';

/** Campos del payload `secrets:save`. Mapea cada secret a su campo. */
const SECRET_FIELD: Record<keyof SystemHealthReport['secrets'], SecretField> = {
  anthropic: 'anthropic',
  elevenlabs: 'elevenlabs',
  gemini: 'gemini',
};

interface ServiceRow {
  key: keyof SystemHealthReport['services'];
  name: string;
  /** Para qué se usa. */
  purpose: string;
  /** Comando para levantarlo si está caído. */
  command: string;
  /** Qué se pierde si no está. */
  degraded: string;
}

const SERVICES: readonly ServiceRow[] = [
  {
    key: 'ollama',
    name: 'Ollama',
    purpose: 'LLM local (Qwen 2.5) + clasificador del router',
    command: 'ollama serve   ·   ollama pull qwen2.5:3b   ·   ollama pull mxbai-embed-large',
    degraded:
      'Sin Ollama, Shiro depende del LLM cloud (Claude). Sin key de Claude tampoco, no responde.',
  },
  {
    key: 'letta',
    name: 'Letta',
    purpose: 'Memoria semántica persistente',
    command: 'docker compose up -d letta',
    degraded:
      'Sin Letta, Shiro no recuerda conversaciones entre sesiones (solo el WAL local de continuidad).',
  },
  {
    key: 'whisper',
    name: 'Whisper (STT)',
    purpose: 'Transcripción de voz a texto',
    command: 'docker compose up -d whisper',
    degraded: 'Sin Whisper, no puedes hablar por voz — solo escribir.',
  },
] as const;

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

function StatusBadge({
  ok,
  checking,
  unknown = false,
  notReady,
  problem,
}: {
  ok: boolean;
  checking: boolean;
  /** Sin reporte porque el core-host no responde: no se sabe, no es «no detectado». */
  unknown?: boolean;
  /** El servicio responde pero aún no está listo: se dice qué espera, no «activo». */
  notReady?: string;
  /** El servicio responde pero le falta algo que hay que arreglar. */
  problem?: string;
}): JSX.Element {
  if (unknown) return <span className={`${styles.badge} ${styles.badgeChecking}`}>sin datos</span>;
  if (problem !== undefined)
    return <span className={`${styles.badge} ${styles.badgeDown}`}>{problem}</span>;
  if (notReady !== undefined)
    return <span className={`${styles.badge} ${styles.badgeChecking}`}>{notReady}</span>;
  if (checking)
    return <span className={`${styles.badge} ${styles.badgeChecking}`}>comprobando…</span>;
  return ok ? (
    <span className={`${styles.badge} ${styles.badgeOk}`}>✓ activo</span>
  ) : (
    <span className={`${styles.badge} ${styles.badgeDown}`}>✕ no detectado</span>
  );
}

export function SetupScreen(): JSX.Element {
  const bus = useBus();
  const [{ activity, initiative, live, notes, senses }] = useCompanion();
  const connected = useConnectionState() === 'open';
  // La tarjeta por «sin conexión» espera la misma gracia que el banner.
  const disconnectedAWhile = useDisconnectedFor();
  const { report, checking, timedOut, refresh } = useSystemHealth({ bus });
  const secrets = useSecretsSave(bus, connected);
  // Sin reporte y sin respuesta del core-host: no hay nada que mostrar salvo el aviso.
  const unreachable = report === null && (timedOut || disconnectedAWhile);
  // Borradores de las keys que el usuario escribe (no se rellenan nunca
  // con el valor real — solo se conoce la presencia). Key por field.
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const serviceStatus = (s: ServiceStatus | undefined): boolean => s === 'ok';

  // La clave que se está guardando. Su borrador se vacía cuando el core-host
  // confirma, no antes: si el guardado falla, lo escrito sigue en el campo y
  // no hay que volver a pegarlo (R-307).
  //
  // Se recuerda también el valor enviado: el campo no se bloquea mientras se
  // guarda, y lo que se escriba entre tanto tampoco se borra.
  const [saving, setSaving] = useState<{ field: SecretField; value: string } | null>(null);

  const saveSecret = (field: SecretField): void => {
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
    <div className={styles.screen}>
      <header className={styles.head}>
        <h1 className={styles.title}>Setup</h1>
        <p className={styles.subtitle}>
          Estado de los servicios que Shiro necesita. Lo que falte se levanta con el comando
          indicado; mientras tanto Shiro funciona en modo degradado.
        </p>
      </header>

      {(timedOut || disconnectedAWhile) && (
        <div className={styles.section} role="alert">
          <h2 className={styles.sectionTitle}>El core-host no responde</h2>
          <p className={styles.degraded}>
            Shiro no consigue hablar con su servidor local, así que no se puede comprobar nada ni
            guardar keys. Reinicia el core-host (o la app) y pulsa «rechequear».
          </p>
        </div>
      )}

      <div className={styles.section}>
        <div className={styles.sectionHead}>
          <h2 className={styles.sectionTitle}>Servicios externos</h2>
          <button
            type="button"
            className={styles.refresh}
            onClick={refresh}
            disabled={checking}
            title="Volver a chequear"
          >
            {checking ? 'comprobando…' : 'rechequear'}
          </button>
        </div>

        <ul className={styles.cards}>
          {SERVICES.map((svc) => {
            const ok = serviceStatus(report?.services[svc.key]);
            // Vivo no es listo: a Ollama le pueden faltar modelos y Whisper
            // puede estar aún cargando el suyo (o ir en CPU, que solo avisa).
            const missing =
              ok && svc.key === 'ollama' ? (report?.readiness?.ollamaMissingModels ?? []) : [];
            const whisper = ok && svc.key === 'whisper' ? report?.readiness?.whisper : undefined;
            const problem =
              missing.length === 1
                ? 'falta un modelo'
                : missing.length > 1
                  ? `faltan ${String(missing.length)} modelos`
                  : undefined;
            const notReady = whisper === 'loading' ? 'cargando el modelo…' : undefined;
            return (
              <li key={svc.key} className={styles.card}>
                <div className={styles.cardHead}>
                  <span className={styles.cardName}>{svc.name}</span>
                  <StatusBadge
                    ok={ok}
                    checking={report === null && checking}
                    unknown={unreachable}
                    {...(notReady !== undefined && { notReady })}
                    {...(problem !== undefined && { problem })}
                  />
                </div>
                <p className={styles.cardPurpose}>{svc.purpose}</p>
                {missing.length > 0 && (
                  <>
                    <p className={styles.degraded}>
                      Ollama responde, pero no tiene descargado todo lo que uso. Bájalo con:
                    </p>
                    {missing.map((model) => (
                      <code key={model} className={styles.command}>
                        {`ollama pull ${model}`}
                      </code>
                    ))}
                  </>
                )}
                {whisper === 'loading' && (
                  <p className={styles.degraded}>
                    Whisper está arrancando y todavía no puedo oírte. Suele tardar menos de un
                    minuto; pulsa «rechequear».
                  </p>
                )}
                {whisper === 'cpu' && (
                  <p className={styles.degraded}>
                    Whisper transcribe en CPU: te oigo, pero más lento que con la tarjeta gráfica.
                  </p>
                )}
                {!ok && report !== null && (
                  <>
                    <code className={styles.command}>{svc.command}</code>
                    <p className={styles.degraded}>{svc.degraded}</p>
                    {svc.key === 'whisper' && (
                      <p className={styles.degraded}>
                        Si está recién arrancado, puede estar cargando el modelo: hasta que termina
                        no contesta. Espera un minuto y pulsa «rechequear».
                      </p>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </div>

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
                      saveSecret(field);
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
            ✓ Guardada. Reinicia Shiro (tray → Salir y reabrir) para aplicarla.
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

      <ActivitySection bus={bus} connected={connected} activity={activity} />
      <InitiativeSection bus={bus} connected={connected} initiative={initiative} />
      <NoticesSection hidden={activity?.scope === 'public'} />
      <NotesSection
        bus={bus}
        connected={connected}
        notes={notes}
        hidden={activity?.scope === 'public'}
      />
      <SensesSection connected={connected} senses={senses} hidden={activity?.scope === 'public'} />
      <LiveSection
        connected={connected}
        live={live}
        senses={senses}
        isPublic={activity?.scope === 'public'}
      />
      <MemorySection bus={bus} connected={connected} />

      <div className={styles.section}>
        <h2 className={styles.sectionTitle}>Atajos de teclado</h2>
        <ul className={styles.shortcuts}>
          {SHORTCUTS.map((s) => (
            <li key={s.desc} className={styles.shortcut}>
              <span className={styles.desc}>{s.desc}</span>
              <span className={styles.keys}>
                {s.keys.map((k, i) => (
                  <span key={`${k}-${String(i)}`} className={styles.kbd}>
                    {k}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

interface Shortcut {
  keys: readonly string[];
  desc: string;
}

const SHORTCUTS: readonly Shortcut[] = [
  { keys: ['Space'], desc: 'Mantener para hablar (push-to-talk)' },
  { keys: ['M'], desc: 'Alternar micrófono (toggle)' },
  { keys: ['Cmd', '/'], desc: 'Mostrar/ocultar chat' },
  { keys: ['Cmd', 'Shift', 'O'], desc: 'Modo overlay flotante' },
  { keys: ['Esc'], desc: 'Cancelar / salir de overlay' },
] as const;
