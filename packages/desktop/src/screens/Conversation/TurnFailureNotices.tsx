/**
 * Avisos de por qué falló un LLM en el turno en curso. Uno por fallo: la nube
 * puede fallar y el local responder, o fallar los dos.
 */

import type { TurnFailure } from '../../state/companion-reducer';
import { describeTurnFailure } from '../../state/turn-failure-text';
import { Notice } from './Notice';

export function TurnFailureNotices({
  failures,
}: {
  failures: readonly TurnFailure[];
}): JSX.Element {
  return (
    <>
      {failures.map((failure) => (
        <Notice key={`${failure.tier}-${failure.reason}`}>{describeTurnFailure(failure)}</Notice>
      ))}
    </>
  );
}
