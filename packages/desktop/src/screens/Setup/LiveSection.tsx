/**
 * LiveSection — cómo va el directo (ADR 0039, paso D-1).
 *
 * Solo enseña: si OBS emite y qué escena se ve, y cómo va el canal del chat,
 * con cuántos mensajes le llegan por minuto. Todo se enciende en el archivo
 * de configuración. Lo que pinta es lo último que anunció el servidor
 * (`live:changed` y, para OBS, `sense:changed`).
 *
 * Del chat solo llega un recuento: en D-1 su texto no sale del servidor.
 */

import type { ChannelState } from '@proyecto-shiro/core';
import type { LiveChannel, LiveReport } from '../../state/live-report';
import { obsIsStreaming, type SenseReport } from '../../state/sense-report';
import { senseDetail, STATUS_LABELS } from './sense-copy';
import styles from './SetupScreen.module.css';

export interface LiveSectionProps {
  connected: boolean;
  /** `null` hasta el primer anuncio del servidor. */
  live: LiveReport | null;
  senses: readonly SenseReport[];
  /** Si hay un modo público puesto. */
  isPublic: boolean;
}

const CHANNEL_NAMES: ReadonlyMap<string, string> = new Map([['twitch', 'El chat de Twitch']]);

const STATE_LABELS: Record<ChannelState, string> = {
  idle: '○ desconectado',
  connecting: '… conectando',
  connected: '✓ conectado',
  'needs-login': '✕ falta el alta',
  failing: '✕ no conecta',
};

function channelDetail({ state, messagesPerMinute }: LiveChannel, isPublic: boolean): string {
  switch (state) {
    case 'idle':
      return isPublic ? 'No está conectado.' : 'Se conecta cuando pones un modo público.';
    case 'connecting':
      return 'Conectando con el chat.';
    case 'connected':
      return messagesPerMinute === 1
        ? '1 mensaje en el último minuto.'
        : `${String(messagesPerMinute)} mensajes en el último minuto.`;
    case 'needs-login':
      return 'Falta dar de alta la cuenta de Shiro, o hay que repetir el alta: en una terminal, npm run twitch:login.';
    case 'failing':
      return 'No consigue conectar. Lo sigue intentando.';
  }
}

export function LiveSection({ connected, live, senses, isPublic }: LiveSectionProps): JSX.Element {
  const obs = senses.find(({ id }) => id === 'obs');
  const channel = live?.channel;
  const channelBadge =
    channel === undefined
      ? undefined
      : {
          idle: styles.badgeChecking,
          connecting: styles.badgeChecking,
          connected: styles.badgeOk,
          'needs-login': styles.badgeDown,
          failing: styles.badgeDown,
        }[channel.state];
  const obsBadge =
    obs === undefined
      ? undefined
      : { ok: styles.badgeOk, unknown: styles.badgeChecking, failing: styles.badgeDown }[
          obs.status
        ];

  let chat = 'El servidor todavía no ha dicho nada.';
  if (live !== null) {
    chat = live.enabled ? 'No hay ningún canal de chat encendido.' : 'Los directos están apagados.';
  }

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Directo</h2>
      <p className={styles.notice}>
        Lo que Shiro sabe de tu directo. Aquí solo se ve cómo va: se enciende en el archivo de
        configuración, en los bloques <code>live:</code> y <code>senses:</code>. Del chat solo
        cuenta los mensajes: lo que dicen todavía no le llega a Shiro.
      </p>
      {!connected && (
        <p className={styles.degraded} role="status">
          Esperando al core-host…
        </p>
      )}
      {connected && !isPublic && obsIsStreaming(senses) && (
        <p className={styles.notice} role="status">
          OBS está emitiendo y no hay un modo público puesto. Si estás en directo, pon «En directo»
          en Actividad.
        </p>
      )}
      {connected && (
        <ul className={styles.notesList}>
          <li className={styles.noteRow}>
            <div className={styles.noteText}>
              OBS
              <span className={styles.noteKind}>
                {obs === undefined
                  ? 'El sentido de OBS está apagado: Shiro no sabe si emites.'
                  : senseDetail(obs, false)}
              </span>
            </div>
            {obs !== undefined && (
              <span className={`${styles.badge} ${obsBadge}`}>{STATUS_LABELS[obs.status]}</span>
            )}
          </li>
          <li className={styles.noteRow}>
            <div className={styles.noteText}>
              {channel === undefined
                ? 'El chat'
                : (CHANNEL_NAMES.get(channel.id) ?? <code>{channel.id}</code>)}
              <span className={styles.noteKind}>
                {channel === undefined ? chat : channelDetail(channel, isPublic)}
              </span>
            </div>
            {channel !== undefined && (
              <span className={`${styles.badge} ${channelBadge}`}>
                {STATE_LABELS[channel.state]}
              </span>
            )}
          </li>
        </ul>
      )}
    </div>
  );
}
