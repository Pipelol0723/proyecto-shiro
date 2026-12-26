import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus, Logger, type EventMap } from '@proyecto-shiro/core';
import { createVoiceActivity, type VoiceActivity } from '../../../src/presence/voice-activity.js';

const audio = {
  audioId: 'first',
  url: '/audio/first.mp3',
  mimeType: 'audio/mpeg',
  userId: 'me',
  turnId: 'turn-1',
};
const secondAudio = { ...audio, audioId: 'second', url: '/audio/second.mp3', turnId: 'turn-2' };

describe('createVoiceActivity', () => {
  let clientCount: number;
  let time: number;
  let bus: EventBus<EventMap>;
  let activity: VoiceActivity;

  beforeEach(() => {
    clientCount = 1;
    time = 0;
    bus = new EventBus<EventMap>({ logger: new Logger('error') });
    activity = createVoiceActivity({ bus, clientCount: () => clientCount, now: () => time });
  });

  it('empieza en silencio y sigue la emisión y el fin del audio', async () => {
    expect(activity.playing()).toBe(false);
    await bus.emit('tts:audio', audio);
    expect(activity.playing()).toBe(true);
    await bus.emit('tts:audio-ended', { userId: audio.userId, audioId: audio.audioId });
    expect(activity.playing()).toBe(false);
  });

  it('un fin con id solo apaga ese audio y un fin sin id apaga todos', async () => {
    await bus.emit('tts:audio', audio);
    await bus.emit('tts:audio', secondAudio);
    await bus.emit('tts:audio-ended', { userId: audio.userId, audioId: audio.audioId });
    expect(activity.playing()).toBe(true);

    await bus.emit('tts:audio', audio);
    await bus.emit('tts:audio-ended', { userId: audio.userId });
    expect(activity.playing()).toBe(false);
  });

  it('una cancelación solo apaga su audio', async () => {
    await bus.emit('tts:audio', audio);
    await bus.emit('tts:audio', secondAudio);
    await bus.emit('tts:cancel', { userId: audio.userId, audioId: audio.audioId });
    expect(activity.playing()).toBe(true);
    await bus.emit('tts:cancel', { userId: secondAudio.userId, audioId: secondAudio.audioId });
    expect(activity.playing()).toBe(false);
  });

  it('un audio caduca a los dos minutos desde que sale', async () => {
    time = 10_000;
    await bus.emit('tts:audio', audio);
    time += 119_000;
    expect(activity.playing()).toBe(true);
    time += 1_000;
    expect(activity.playing()).toBe(false);
  });

  it('un turno que se quedó sin voz no da por acabada la que suena', async () => {
    await bus.emit('tts:audio', audio);
    await bus.emit('tts:audio-ended', { userId: audio.userId, turnId: 'otro' });
    expect(activity.playing()).toBe(true);
  });

  it('al consultar sin clientes olvida el audio anterior a la reconexión', async () => {
    await bus.emit('tts:audio', audio);
    expect(activity.playing()).toBe(true);
    clientCount = 0;
    expect(activity.playing()).toBe(false);
    clientCount = 1;
    expect(activity.playing()).toBe(false);
  });

  it.each(['tts:audio-ended', 'tts:cancel'] as const)(
    'ignora %s si el id recibido es inválido',
    async (event) => {
      await bus.emit('tts:audio', audio);
      const malformed: unknown = { userId: audio.userId, audioId: 1 };
      await bus.emit(event, malformed as EventMap[typeof event]);
      expect(activity.playing()).toBe(true);
    },
  );

  it('ignora un tts:audio sin un id válido', async () => {
    const malformed: unknown = { ...audio, audioId: 1 };
    await bus.emit('tts:audio', malformed as EventMap['tts:audio']);
    await bus.emit('tts:audio', undefined as unknown as EventMap['tts:audio']);
    expect(activity.playing()).toBe(false);
  });

  it('dispose deja de escuchar los tres eventos', async () => {
    const off = vi.spyOn(bus, 'off');
    activity.dispose();
    expect(off.mock.calls.map(([event]) => event)).toEqual([
      'tts:audio',
      'tts:audio-ended',
      'tts:cancel',
    ]);
    await bus.emit('tts:audio', audio);
    expect(activity.playing()).toBe(false);
  });
});
