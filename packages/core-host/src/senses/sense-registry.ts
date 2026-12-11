/**
 * Los sentidos que el servidor conoce (ADR 0038 §9): los que el bloque
 * `senses:` puede nombrar y cómo se crea cada uno con sus ajustes.
 *
 * Añadir un sentido es añadirlo aquí. Uno apagado no se crea: no carga nada
 * ni le pregunta nada al sistema.
 */
import {
  ComputerSense,
  computerSenseSpec,
  DiscordSense,
  discordSenseSpec,
  MusicSense,
  musicSenseSpec,
  ObsSense,
  obsSenseSpec,
  parseSensesConfig,
  type AudioReader,
  type ComputerReader,
  type ObsReader,
  type SenseSettingsSpec,
} from '@proyecto-shiro/core/node';
import { createObsReader, type ObsReaderOptions } from '../live/obs-reader.js';
import type { SenseEntry } from './sense-hub.js';
import { createWindowsAudioReader } from './windows-audio-reader.js';
import { createWindowsComputerReader } from './windows-computer-reader.js';

/** Los sentidos registrados. Un bloque de `senses:` con otro nombre es un error. */
export const SENSE_SPECS: readonly SenseSettingsSpec[] = [
  computerSenseSpec,
  musicSenseSpec,
  discordSenseSpec,
  obsSenseSpec,
];

export interface BuildSensesOptions {
  /** Para los tests. Sin él, el lector de Windows. */
  computerReader?: ComputerReader;
  /** Para los tests. Sin él, cada sentido que mira el audio crea el suyo de Windows. */
  audioReader?: AudioReader;
  /** Para los tests: quién crea el lector de OBS. Sin él, el que habla con OBS. */
  obsReader?: (options: ObsReaderOptions) => ObsReader;
}

/**
 * Valida el bloque `senses:` y crea los sentidos encendidos, cada uno con su
 * cadencia. Lanza `SensesConfigError` si el bloque no encaja: el servidor no
 * arranca con una errata que deje encendido lo que el dueño quiso apagar.
 */
export function buildSenses(raw: unknown, options: BuildSensesOptions = {}): SenseEntry[] {
  const settings = parseSensesConfig(raw, SENSE_SPECS);
  const entries: SenseEntry[] = [];

  const computer = settings.get(computerSenseSpec);
  if (computer.enabled) {
    const reader = options.computerReader ?? createWindowsComputerReader();
    entries.push({
      sense: new ComputerSense(computer.own, reader),
      everyMs: computer.every_seconds * 1000,
      inContext: computer.in_context,
    });
  }

  // Cada uno con su lector: parar un sentido no puede parar el otro.
  const music = settings.get(musicSenseSpec);
  if (music.enabled) {
    const reader = options.audioReader ?? createWindowsAudioReader();
    entries.push({
      sense: new MusicSense(music.own, reader),
      everyMs: music.every_seconds * 1000,
      inContext: music.in_context,
    });
  }

  const discord = settings.get(discordSenseSpec);
  if (discord.enabled) {
    const reader = options.audioReader ?? createWindowsAudioReader();
    entries.push({
      sense: new DiscordSense(reader),
      everyMs: discord.every_seconds * 1000,
      inContext: discord.in_context,
    });
  }

  const obs = settings.get(obsSenseSpec);
  if (obs.enabled) {
    // La contraseña sale del entorno (del `.env` o de `secrets.env`), nunca de
    // la configuración. Crear el lector no conecta con nadie.
    const password = process.env.OBS_WEBSOCKET_PASSWORD ?? '';
    const audioSource = obs.own.shiro_audio_source;
    const reader = (options.obsReader ?? createObsReader)({
      port: obs.own.port,
      ...(password !== '' ? { password } : {}),
      ...(audioSource !== undefined ? { audioSource } : {}),
    });
    entries.push({
      sense: new ObsSense(obs.own, reader),
      everyMs: obs.every_seconds * 1000,
      inContext: obs.in_context,
    });
  }

  return entries;
}
