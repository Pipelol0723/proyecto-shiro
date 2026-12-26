/**
 * Qué filas tiene el hilo (RD-4). Función pura: del historial a una lista
 * plana con los días, los mensajes y lo que cuelga de ellos (lo que Shiro hizo
 * con herramientas, un turno que falló y una voz que se cortó).
 *
 * Un fallo o un corte no son mensajes de Shiro: son filas propias, y no se
 * leen en voz (ADR 0016, nota del 2026-12-25).
 */

import { localDay } from '@proyecto-shiro/core';
import type { CompanionMessage, ToolAction, TurnFailure } from '../../state/companion-reducer';
import { describeTurnFailure } from '../../state/turn-failure-text';
import { dayLabel } from './thread-time';

export interface ThreadInput {
  history: readonly CompanionMessage[];
  /** Turnos aceptados que aún no han acabado. */
  pendingTurnIds: readonly string[];
  /** Lo que Shiro está diciendo ahora, o vacío. */
  subtitle: string;
  /** El día de hoy, `AAAA-MM-DD`. */
  today: string;
}

export interface FailureView {
  /**
   * `trying`: falló la nube y lo intenta el modelo local. `answered`: contestó
   * él. `lost`: el mensaje se quedó sin respuesta.
   */
  outcome: 'trying' | 'answered' | 'lost';
  title: string;
  causes: string[];
  /** Se arregla en Sistema → Claves. */
  checkKey: boolean;
}

export type ThreadItem = { key: string } & (
  | { kind: 'day'; label: string }
  | { kind: 'message'; message: CompanionMessage; sounding: boolean }
  | { kind: 'action'; action: ToolAction }
  /** `retry`: el mensaje que se puede volver a mandar. */
  | { kind: 'failure'; failure: FailureView; retry?: string }
  /** `text`: lo que Shiro no acabó de decir. */
  | { kind: 'voice-cut'; text: string }
);

export type FailureItem = Extract<ThreadItem, { kind: 'failure' }>;
export type VoiceCutItem = Extract<ThreadItem, { kind: 'voice-cut' }>;

const TITLES: Record<FailureView['outcome'], string> = {
  trying: 'Pruebo con el modelo local',
  answered: 'Contesté con el modelo local',
  lost: 'No pude responder',
};

export const VOICE_CUT = {
  title: 'Me quedé a medias',
  cause: 'Se cortó la conexión mientras hablaba.',
} as const;

function failureView(
  failures: readonly TurnFailure[],
  answered: boolean,
  pending: boolean,
): FailureView | undefined {
  const cloud = failures.filter(({ tier }) => tier === 'cloud');
  const localFailed = cloud.length < failures.length;
  let outcome: FailureView['outcome'] = 'lost';
  if (answered) outcome = 'answered';
  else if (pending && !localFailed) outcome = 'trying';

  // Contestó: solo importa por qué no lo hizo la nube.
  const told = answered ? cloud : failures;
  if (told.length === 0) return undefined;
  return {
    outcome,
    title: TITLES[outcome],
    causes: [...new Set(told.map(describeTurnFailure))],
    checkKey: told.some(
      ({ tier, reason }) => tier === 'cloud' && (reason === 'missing-key' || reason === 'auth'),
    ),
  };
}

export function threadItems({
  history,
  pendingTurnIds,
  subtitle,
  today,
}: ThreadInput): ThreadItem[] {
  const answeredTurns = new Set(
    history.flatMap(({ role, turnId }) =>
      role === 'shiro' && turnId !== undefined ? [turnId] : [],
    ),
  );
  let sounding = -1;
  if (subtitle !== '') {
    history.forEach(({ role, text }, index) => {
      if (role === 'shiro' && text === subtitle) sounding = index;
    });
  }

  const items: ThreadItem[] = [];
  let lastDay: string | undefined;
  history.forEach((message, index) => {
    // El historial solo crece por el final: el índice identifica al mensaje.
    const id = String(index);
    const at = new Date(message.timestamp);
    if (!Number.isNaN(at.getTime())) {
      const day = localDay(at);
      if (day !== lastDay) {
        items.push({ kind: 'day', key: `${id}-day`, label: dayLabel(day, today) });
      }
      lastDay = day;
    }

    items.push({ kind: 'message', key: id, message, sounding: index === sounding });
    message.actions?.forEach((action, position) => {
      items.push({ kind: 'action', key: `${id}-action-${String(position)}`, action });
    });
    if (message.voiceCut === true) {
      items.push({ kind: 'voice-cut', key: `${id}-cut`, text: message.text });
    }

    const { failures, turnId } = message;
    if (failures === undefined) return;
    const pending = turnId !== undefined && pendingTurnIds.includes(turnId);
    const answered = turnId !== undefined && answeredTurns.has(turnId);
    const failure = failureView(failures, answered, pending);
    if (failure === undefined) return;
    const last = index === history.length - 1;
    const canRetry = failure.outcome === 'lost' && !pending && last;
    items.push({
      kind: 'failure',
      key: `${id}-failure`,
      failure,
      ...(canRetry ? { retry: message.text } : {}),
    });
  });
  return items;
}

/**
 * El fallo o el corte de lo último que pasó, si lo hubo: con el historial
 * plegado se cuenta en el escenario.
 */
export function threadTail(input: ThreadInput): FailureItem | VoiceCutItem | undefined {
  const { history } = input;
  const turnId = history.at(-1)?.turnId;
  // Lo último y, si es una respuesta, el mensaje al que contesta.
  const from = history.findIndex(
    (message, index) =>
      index === history.length - 1 || (turnId !== undefined && message.turnId === turnId),
  );
  if (from < 0) return undefined;
  const items = threadItems({ ...input, history: history.slice(from) });
  const isProblem = (item: ThreadItem): item is FailureItem | VoiceCutItem =>
    item.kind === 'failure' || item.kind === 'voice-cut';
  return items.filter(isProblem).at(-1);
}

/**
 * Lo mismo, para un lector de pantalla. De un turno que al final contestó no
 * dice nada: el porqué ya lo dijo al probar con el modelo local, y ahora toca
 * la respuesta.
 */
export function announceTail(item: FailureItem | VoiceCutItem): string {
  if (item.kind === 'voice-cut') return `${VOICE_CUT.title}. ${VOICE_CUT.cause}`;
  const { outcome, title, causes } = item.failure;
  return outcome === 'answered' ? '' : `${title}. ${causes.join(' ')}`;
}
