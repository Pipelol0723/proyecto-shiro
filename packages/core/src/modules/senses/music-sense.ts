/**
 * El sentido de la música (SE-3, ADR 0038): si suena música y en qué
 * reproductor.
 *
 * Del sistema solo sale qué programas están sonando y con qué nivel. Nunca
 * lo que suena ni el título de la canción: ese texto lo escribió otro y no
 * se admite todavía (ADR 0038 §3).
 *
 * El reproductor tampoco sale tal cual. Se busca en la tabla del dueño, que
 * le da el nombre que Shiro dice; lo que suena en un programa que no está en
 * la tabla no es música.
 *
 * Mira un instante cada vez, y entre dos canciones hay silencio: por eso da
 * la música por parada solo tras medio minuto sin oírla. Ese aguante no
 * sigue a la cadencia: si el dueño espacia las lecturas más de medio minuto,
 * una que caiga en un silencio la da por parada.
 */

import { z } from 'zod';
import type { ISense } from '../../interfaces/ISense.js';
import type { SenseSettingsSpec } from '../../senses/senses-config.js';
import type { SenseFacts, SenseFactsSpec } from '../../types/senses.js';
import type { AudioReader } from './audio-reader.js';
import { normalizeExecutable } from './computer-sense.js';
import { spokenNameSchema } from './spoken-name.js';

/** No suena ningún reproductor de la tabla. */
export const NO_PLAYER = 'none';
/** Cuántos reproductores caben en la tabla: sus nombres van al contexto del modelo. */
export const MAX_PLAYERS = 20;
/** Hasta este nivel (de 0 a 1), este incluido, un programa no cuenta como sonando. */
export const MUSIC_LEVEL_FLOOR = 0.001;
/** Cuánto aguanta la música «sonando» tras la última vez que se oyó. */
export const MUSIC_HOLD_MS = 30_000;

export const MusicSenseSettingsSchema = z.strictObject({
  /**
   * Los reproductores, por ejecutable (con o sin `.exe`), con el nombre que
   * Shiro dice. De una ruta solo cuenta el nombre del archivo.
   */
  players: z
    .record(z.string(), z.strictObject({ name: spokenNameSchema([NO_PLAYER]) }))
    .default(() => ({ spotify: { name: 'Spotify' } }))
    .superRefine((players, ctx) => {
      if (Object.keys(players).length > MAX_PLAYERS) {
        ctx.addIssue({
          code: 'custom',
          message: `la tabla admite ${String(MAX_PLAYERS)} reproductores como mucho`,
        });
      }
      const seen = new Set<string>();
      for (const key of Object.keys(players)) {
        const executable = normalizeExecutable(key);
        if (executable === '') {
          ctx.addIssue({ code: 'custom', path: [key], message: 'falta el ejecutable' });
        } else if (seen.has(executable)) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'el ejecutable está repetido' });
        }
        seen.add(executable);
      }
    }),
});
export type MusicSenseSettings = z.infer<typeof MusicSenseSettingsSchema>;

/** Lo que el arranque necesita para validar el bloque `senses.music`. */
export const musicSenseSpec: SenseSettingsSpec<MusicSenseSettings> = {
  id: 'music',
  source: 'local',
  everySeconds: 10,
  own: MusicSenseSettingsSchema,
};

export class MusicSense implements ISense {
  readonly id = musicSenseSpec.id;
  readonly source = musicSenseSpec.source;
  readonly scope = 'private';
  readonly facts: SenseFactsSpec;

  private readonly players = new Map<string, string>();
  private lastPlaying: { name: string; at: number } | undefined;

  constructor(
    settings: MusicSenseSettings,
    private readonly reader: AudioReader,
    private readonly now: () => number = Date.now,
  ) {
    // Una copia: si alguien cambia los ajustes después, la declaración no se mueve.
    for (const [key, { name }] of Object.entries(settings.players)) {
      this.players.set(normalizeExecutable(key), name);
    }
    this.facts = {
      playing: { type: 'boolean' },
      player: { type: 'enum', values: [...new Set(this.players.values()), NO_PLAYER] },
    };
  }

  async start(signal: AbortSignal): Promise<void> {
    this.lastPlaying = undefined;
    await this.reader.start(signal);
  }

  async read(signal: AbortSignal): Promise<SenseFacts> {
    const reading: unknown = await this.reader.read('output', signal);
    const message = 'el equipo dio una lista de sonido que no vale';
    if (!Array.isArray(reading)) throw new Error(message);
    const sessions: readonly unknown[] = reading;
    // Los reproductores de la tabla que suenan ahora, en el orden en que llegan.
    const sounding = new Set<string>();
    for (const session of sessions) {
      if (typeof session !== 'object' || session === null || Array.isArray(session)) {
        throw new Error(message);
      }
      const executable = 'executable' in session ? session.executable : undefined;
      const level = 'level' in session ? session.level : undefined;
      if (
        typeof executable !== 'string' ||
        typeof level !== 'number' ||
        !Number.isFinite(level) ||
        level < 0
      ) {
        throw new Error(message);
      }
      const name = this.players.get(normalizeExecutable(executable));
      if (name !== undefined && level > MUSIC_LEVEL_FLOOR) sounding.add(name);
    }
    // Con dos sonando a la vez se queda con el que ya decía: el orden en que
    // el sistema los da puede cambiar de una lectura a otra.
    const [first] = sounding;
    const kept = this.lastPlaying?.name;
    const player = kept !== undefined && sounding.has(kept) ? kept : first;
    if (player !== undefined) {
      this.lastPlaying = { name: player, at: this.now() };
      return { playing: true, player };
    }
    // El silencio entre dos canciones no es parar. Si el reloj retrocedió, se olvida.
    if (this.lastPlaying !== undefined) {
      const elapsed = this.now() - this.lastPlaying.at;
      if (elapsed >= 0 && elapsed < MUSIC_HOLD_MS) {
        return { playing: true, player: this.lastPlaying.name };
      }
    }
    this.lastPlaying = undefined;
    return { playing: false, player: NO_PLAYER };
  }

  async stop(): Promise<void> {
    this.lastPlaying = undefined;
    await this.reader.stop();
  }
}
