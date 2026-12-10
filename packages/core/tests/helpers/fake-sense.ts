/**
 * Un sentido de mentira para los tests: devuelve lo que se le ponga en `next`,
 * también algo que no encaja con su declaración.
 */
import type { ISense } from '../../src/interfaces/ISense.js';
import type { SenseFacts, SenseFactsSpec } from '../../src/types/senses.js';

export class FakeSense implements ISense {
  readonly id = 'fake';
  readonly source = 'local';
  readonly scope = 'private';
  readonly facts: SenseFactsSpec = {
    active: { type: 'boolean' },
    idle_seconds: { type: 'number' },
    kind: { type: 'enum', values: ['work', 'game', 'other'] },
  };

  /** Lo que devuelve la próxima lectura. */
  next: unknown = { active: true, idle_seconds: 0, kind: 'work' };
  running = false;

  start(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new Error('abortado'));
    this.running = true;
    return Promise.resolve();
  }

  read(signal: AbortSignal): Promise<SenseFacts> {
    if (signal.aborted) return Promise.reject(new Error('abortado'));
    if (!this.running) return Promise.reject(new Error('parado'));
    return Promise.resolve(this.next as SenseFacts);
  }

  stop(): Promise<void> {
    this.running = false;
    return Promise.resolve();
  }
}
