import { describe, expect, it, vi } from 'vitest';
import { describeChannelContract } from '../../helpers/channel-contract.js';
import { createFakeChannel } from '../../helpers/fake-channel.js';

describeChannelContract('el de mentira', {
  make: () => createFakeChannel(),
  outcome: 'connected',
});

describeChannelContract('el de mentira, sin alta', {
  make: () => createFakeChannel({ outcome: 'needs-login' }),
  outcome: 'needs-login',
});

describe('createFakeChannel', () => {
  const live = (): AbortSignal => new AbortController().signal;

  it('avisa cuando cambia cómo le va, y solo entonces', async () => {
    const onChange = vi.fn();
    const channel = createFakeChannel({ id: 'twitch', onChange });
    expect(channel.id).toBe('twitch');

    await channel.start(live());
    expect(onChange).toHaveBeenCalledTimes(1);
    channel.set('connected', 12);
    expect(channel.status()).toStrictEqual({ state: 'connected', messagesPerMinute: 12 });
    channel.set('connected', 12);
    expect(onChange).toHaveBeenCalledTimes(2);

    channel.set('failing', 7);
    expect(channel.status()).toStrictEqual({ state: 'failing', messagesPerMinute: 0 });
    await channel.stop();
    await channel.stop();
    expect(onChange).toHaveBeenCalledTimes(4);
  });

  it('parado no hace caso a lo que se le diga', () => {
    const onChange = vi.fn();
    const channel = createFakeChannel({ onChange });
    channel.set('connected', 3);
    expect(channel.status()).toStrictEqual({ state: 'idle', messagesPerMinute: 0 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('cuenta cuántas veces se le pide arrancar y parar', async () => {
    const channel = createFakeChannel();
    await channel.start(live());
    await channel.start(live());
    await channel.stop();
    expect(channel).toMatchObject({ starts: 2, stops: 1 });
  });
});
