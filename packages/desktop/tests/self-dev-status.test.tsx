/**
 * Lo que el cliente sabe de una sesión de self-dev, a partir de los
 * `selfdev:progress` y `selfdev:done` del servidor. `EventBus` de verdad.
 */

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it } from 'vitest';
import {
  EventBus,
  InProcessTransport,
  Logger,
  type EventMap,
  type TransportState,
} from '@proyecto-shiro/core';
import { BusProvider } from '../src/bus-context';
import { ConnectionProvider } from '../src/connection/connection-context';
import { useSelfDevStatus } from '../src/state/useSelfDevStatus';

const PROGRESS: EventMap['selfdev:progress'] = {
  sessionId: 's1',
  topic: 'arreglar el lip-sync',
  phase: 'generating',
};
const DONE: EventMap['selfdev:done'] = {
  sessionId: 's1',
  topic: 'arreglar el lip-sync',
  ok: true,
  prUrl: 'https://github.com/o/r/pull/42',
  branch: 'shiro/arreglar-el-lip-sync',
};

function mount() {
  const bus = new EventBus<EventMap>({
    logger: new Logger('error', { module: 'test' }),
    transports: [new InProcessTransport()],
  });
  let state: TransportState = 'open';
  let notify: ((state: TransportState) => void) | undefined;
  const source = {
    getState: () => state,
    onStateChange: (listener: (state: TransportState) => void) => {
      notify = listener;
      return () => undefined;
    },
  };
  const { result } = renderHook(() => useSelfDevStatus(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <BusProvider bus={bus}>
        <ConnectionProvider source={source}>{children}</ConnectionProvider>
      </BusProvider>
    ),
  });
  return {
    now: () => result.current,
    emit: <K extends keyof EventMap>(event: K, payload: EventMap[K]) =>
      act(() => bus.emit(event, payload)),
    connection: (next: TransportState) => {
      state = next;
      act(() => notify?.(next));
    },
  };
}

it('sigue la sesión hasta su resultado, y el resultado se queda hasta cerrarlo', async () => {
  const { now, emit } = mount();
  expect(now()).toMatchObject({ session: null, result: null });

  await emit('selfdev:progress', PROGRESS);
  expect(now().session).toMatchObject({ topic: PROGRESS.topic, phase: 'generating', lost: false });

  await emit('selfdev:done', DONE);
  expect(now().session).toBeNull();
  expect(now().result).toMatchObject({ ok: true, prUrl: DONE.prUrl });

  act(() => {
    now().dismiss();
  });
  expect(now().result).toBeNull();
});

it('una sesión nueva quita el resultado de la anterior', async () => {
  const { now, emit } = mount();
  await emit('selfdev:done', DONE);
  await emit('selfdev:progress', PROGRESS);
  expect(now().result).toBeNull();
});

// El servidor no repite cómo va al volver, y si se reinició la sesión ya no existe.
it('si se corta la conexión, no afirma que siga en marcha hasta tener noticias', async () => {
  const { now, emit, connection } = mount();
  await emit('selfdev:progress', PROGRESS);
  connection('closed');
  connection('open');
  expect(now().session?.lost).toBe(true);

  await emit('selfdev:progress', { ...PROGRESS, phase: 'eval' });
  expect(now().session).toMatchObject({ phase: 'eval', lost: false });

  connection('closed');
  act(() => {
    now().dismiss();
  });
  expect(now().session).toBeNull();
});
