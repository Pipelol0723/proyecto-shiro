/**
 * El sentido de Discord (SE-3, ADR 0038): si el dueño está en una llamada.
 *
 * Mira si el programa de Discord tiene un micrófono abierto. No lee con
 * quién habla el dueño, en qué canal ni lo que se oye, y del micrófono no
 * mira ni el nivel.
 *
 * Dos límites: Discord abierto en un navegador no se ve, y la página de
 * ajustes de voz de Discord también abre el micrófono y cuenta como llamada.
 */

import { z } from 'zod';
import type { ISense } from '../../interfaces/ISense.js';
import type { SenseSettingsSpec } from '../../senses/senses-config.js';
import type { SenseFacts, SenseFactsSpec } from '../../types/senses.js';
import type { AudioReader } from './audio-reader.js';
import { normalizeExecutable } from './computer-sense.js';

/** Los ejecutables de Discord: el normal y sus versiones de prueba. */
export const DISCORD_EXECUTABLES: readonly string[] = [
  'discord',
  'discordptb',
  'discordcanary',
  'discorddevelopment',
];

export const DiscordSenseSettingsSchema = z.strictObject({});
export type DiscordSenseSettings = z.infer<typeof DiscordSenseSettingsSchema>;

/** Lo que el arranque necesita para validar el bloque `senses.discord`. No tiene ajustes propios. */
export const discordSenseSpec: SenseSettingsSpec<DiscordSenseSettings> = {
  id: 'discord',
  source: 'local',
  everySeconds: 10,
  own: DiscordSenseSettingsSchema,
};

export class DiscordSense implements ISense {
  readonly id = discordSenseSpec.id;
  readonly source = discordSenseSpec.source;
  readonly scope = 'private';
  readonly facts: SenseFactsSpec = { in_call: { type: 'boolean' } };

  constructor(private readonly reader: AudioReader) {}

  async start(signal: AbortSignal): Promise<void> {
    await this.reader.start(signal);
  }

  async read(signal: AbortSignal): Promise<SenseFacts> {
    const reading: unknown = await this.reader.read('input', signal);
    const message = 'el equipo dio una lista de micrófonos que no vale';
    if (!Array.isArray(reading)) throw new Error(message);
    const sessions: readonly unknown[] = reading;
    let inCall = false;
    for (const session of sessions) {
      if (
        typeof session !== 'object' ||
        session === null ||
        Array.isArray(session) ||
        !('executable' in session) ||
        typeof session.executable !== 'string'
      ) {
        throw new Error(message);
      }
      inCall ||= DISCORD_EXECUTABLES.includes(normalizeExecutable(session.executable));
    }
    return { in_call: inCall };
  }

  async stop(): Promise<void> {
    await this.reader.stop();
  }
}
