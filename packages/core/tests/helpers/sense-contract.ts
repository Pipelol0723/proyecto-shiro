/**
 * Las pruebas que todo sentido tiene que pasar (ADR 0038, notas de
 * implementación): lo que devuelve respeta su declaración, `start` y `read`
 * fallan con una señal ya abortada y nada queda vivo tras `stop`.
 *
 * Cada sentido las llama desde su propio archivo de tests, además de las
 * suyas. Abortar una lectura que ya está en curso depende de cómo lea cada
 * uno: eso lo prueba cada sentido en sus tests.
 */
import { describe, expect, it } from 'vitest';
import type { ISense } from '../../src/interfaces/ISense.js';
import { checkSenseFacts, senseSpecProblems } from '../../src/types/senses.js';

export interface SenseContractOptions {
  /** Un sentido nuevo, sin arrancar. Se llama una vez por prueba. */
  create: () => ISense;
  /** Si queda algo vivo (un proceso, una conexión) del último sentido creado. */
  alive: () => boolean;
}

export function describeSenseContract(name: string, { create, alive }: SenseContractOptions): void {
  describe(`contrato de sentido: ${name}`, () => {
    it('declara una lista de datos que el servidor admite', () => {
      const sense = create();
      expect(sense.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(senseSpecProblems(sense.facts)).toStrictEqual([]);
    });

    it('lo que devuelve respeta su declaración', async () => {
      const sense = create();
      await sense.start(new AbortController().signal);
      try {
        const facts = await sense.read(new AbortController().signal);
        expect(checkSenseFacts(sense.facts, facts)).toStrictEqual(facts);
      } finally {
        await sense.stop();
      }
    });

    it('read falla sin esperar si la señal ya está abortada', async () => {
      const sense = create();
      await sense.start(new AbortController().signal);
      try {
        await expect(sense.read(AbortSignal.abort())).rejects.toBeDefined();
      } finally {
        await sense.stop();
      }
    });

    it('start falla y no deja nada vivo si la señal ya está abortada', async () => {
      const sense = create();
      await expect(sense.start(AbortSignal.abort())).rejects.toBeDefined();
      // Antes de `stop`: es `start` quien tiene que dejarlo todo cerrado.
      expect(alive()).toBe(false);
      await sense.stop();
    });

    it('pararlo sin haber arrancado no es un error', async () => {
      const sense = create();
      await expect(sense.stop()).resolves.toBeUndefined();
      expect(alive()).toBe(false);
    });

    it('tras un arranque fallido se le puede volver a arrancar', async () => {
      const sense = create();
      await expect(sense.start(AbortSignal.abort())).rejects.toBeDefined();
      await sense.start(new AbortController().signal);
      try {
        expect(alive()).toBe(true);
      } finally {
        await sense.stop();
      }
    });

    it('no deja nada vivo tras stop, y pararlo dos veces no es un error', async () => {
      const sense = create();
      await sense.start(new AbortController().signal);
      // Si aquí no hay nada vivo, la sonda del test no mide nada.
      expect(alive()).toBe(true);
      await sense.read(new AbortController().signal);
      await sense.stop();
      expect(alive()).toBe(false);
      await expect(sense.stop()).resolves.toBeUndefined();
    });
  });
}
