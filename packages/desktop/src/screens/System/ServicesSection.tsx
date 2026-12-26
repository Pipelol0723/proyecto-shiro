/**
 * ServicesSection — el estado en vivo de los servicios externos (Ollama, Letta
 * y Whisper), con el comando exacto para levantar lo que falte.
 *
 * El chequeo lo hace el core-host y lo emite por `system:health` (ADR 0024 §6);
 * aquí solo se pinta. Shiro funciona en **modo degradado** si falta algo: cada
 * fila explica qué se pierde.
 */

import type { ServiceStatus, SystemHealthReport } from '@proyecto-shiro/core';
import { StatusBadge } from './StatusBadge';
import styles from './SystemScreen.module.css';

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

export interface ServicesSectionProps {
  report: SystemHealthReport | null;
  checking: boolean;
  /** Sin reporte y sin respuesta del core-host: no se sabe nada. */
  unreachable: boolean;
  refresh: () => void;
}

export function ServicesSection({
  report,
  checking,
  unreachable,
  refresh,
}: ServicesSectionProps): JSX.Element {
  const serviceStatus = (s: ServiceStatus | undefined): boolean => s === 'ok';

  return (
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
          const notReady = whisper === 'loading' ? 'cargando el modelo' : undefined;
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
                  Whisper está arrancando y todavía no puedo oírte. Suele tardar menos de un minuto;
                  pulsa «rechequear».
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
                      Si está recién arrancado, puede estar cargando el modelo: hasta que termina no
                      contesta. Espera un minuto y pulsa «rechequear».
                    </p>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
