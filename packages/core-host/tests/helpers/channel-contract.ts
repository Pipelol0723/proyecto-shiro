/**
 * La batería común de un canal público (ADR 0039 §2): lo que `IPublicChannel`
 * promete a quien lo usa, sea cual sea la plataforma. Cada canal la pasa en
 * su propio archivo de tests, con la red que necesite ya de mentira.
 *
 * Lo que pide tener un intento a medias o una conexión que se corta lo prueba
 * cada canal en su archivo, con su red de mentira: que vuelve a conectar él
 * tras un corte, y que abortar la señal durante el primer intento lo deja
 * parado y hace fallar a `start`. Tampoco puede saber desde aquí si un canal
 * parado tiene algo abierto.
 */

import { CHANNEL_STATES, type IPublicChannel } from '@proyecto-shiro/core';
import { describe, expect, it } from 'vitest';

export interface ChannelContractOptions {
  /** Un canal nuevo, parado, con lo de fuera preparado para que conecte. */
  make: () => IPublicChannel | Promise<IPublicChannel>;
  /** Cómo debe quedar tras el primer intento. Sin él, vale cualquiera menos parado. */
  outcome?: Exclude<(typeof CHANNEL_STATES)[number], 'idle'>;
}

const IDLE = { state: 'idle', messagesPerMinute: 0 } as const;

export function describeChannelContract(name: string, options: ChannelContractOptions): void {
  const live = (): AbortSignal => new AbortController().signal;

  describe(`contrato de un canal público — ${name}`, () => {
    it('su nombre sirve para la configuración y para los eventos', async () => {
      const channel = await options.make();
      expect(channel.id).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
    });

    it('recién creado está parado', async () => {
      const channel = await options.make();
      expect(channel.status()).toStrictEqual(IDLE);
    });

    it('pararlo sin haber arrancado, y dos veces, no es un error', async () => {
      const channel = await options.make();
      await channel.stop();
      await channel.stop();
      expect(channel.status()).toStrictEqual(IDLE);
    });

    it('arrancar se resuelve al acabar el primer intento y deja dicho cómo va', async () => {
      const channel = await options.make();
      try {
        await channel.start(live());
        const { state, messagesPerMinute } = channel.status();
        expect(CHANNEL_STATES).toContain(state);
        expect(state).not.toBe('idle');
        if (options.outcome !== undefined) expect(state).toBe(options.outcome);
        expect(Number.isSafeInteger(messagesPerMinute)).toBe(true);
        expect(messagesPerMinute).toBeGreaterThanOrEqual(0);
        if (state !== 'connected') expect(messagesPerMinute).toBe(0);
      } finally {
        await channel.stop();
      }
    });

    it('pararlo lo deja parado, y se le puede volver a arrancar', async () => {
      const channel = await options.make();
      try {
        await channel.start(live());
        await channel.stop();
        expect(channel.status()).toStrictEqual(IDLE);
        await channel.start(live());
        expect(channel.status().state).not.toBe('idle');
      } finally {
        await channel.stop();
      }
      expect(channel.status()).toStrictEqual(IDLE);
    });

    it('arrancarlo otra vez sin haber parado no es un error, y una parada basta', async () => {
      const channel = await options.make();
      try {
        await channel.start(live());
        await channel.start(live());
        expect(channel.status().state).not.toBe('idle');
      } finally {
        await channel.stop();
      }
      expect(channel.status()).toStrictEqual(IDLE);
    });

    it('pararlo durante el primer intento lo deja parado y no hace fallar a start', async () => {
      const channel = await options.make();
      const starting = channel.start(live());
      await channel.stop();
      await expect(starting).resolves.toBeUndefined();
      expect(channel.status()).toStrictEqual(IDLE);
    });

    it('abortar la señal después del primer intento no lo para', async () => {
      const channel = await options.make();
      const controller = new AbortController();
      try {
        await channel.start(controller.signal);
        controller.abort(new Error('ya no cuenta'));
        expect(channel.status().state).not.toBe('idle');
      } finally {
        await channel.stop();
      }
    });

    it('con la señal ya abortada falla, se queda parado y se le puede volver a llamar', async () => {
      const channel = await options.make();
      try {
        await expect(
          channel.start(AbortSignal.abort(new Error('ya no hace falta'))),
        ).rejects.toBeDefined();
        expect(channel.status()).toStrictEqual(IDLE);
        await channel.start(live());
        expect(channel.status().state).not.toBe('idle');
      } finally {
        await channel.stop();
      }
    });
  });
}
