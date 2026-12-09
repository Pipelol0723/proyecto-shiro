/**
 * La config real del repo (`config/modules.config.yaml`) trae la iniciativa
 * apagada (ADR 0036 §8) y su bloque pasa la validación estricta: una errata al
 * documentarlo no llega a nadie.
 */

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Logger } from '@proyecto-shiro/core';
import { ConfigLoader, parseInitiativeConfig } from '@proyecto-shiro/core/node';

describe('config/modules.config.yaml', () => {
  it('trae la iniciativa apagada, con voz en la nube y juicio local', () => {
    const path = fileURLToPath(
      new URL('../../../../../config/modules.config.yaml', import.meta.url),
    );
    const config = new ConfigLoader({ logger: new Logger('error') }).loadModulesConfig(path);
    expect(parseInitiativeConfig(config.initiative)).toStrictEqual({
      level: 'off',
      voice: 'cloud',
      judge: 'local',
      judge_timeout_seconds: 30,
      return_after_minutes: 30,
      greeting_after_minutes: 240,
      opinion_after_minutes: 10,
      break_after_minutes: 120,
      break_rest_minutes: 5,
      improve_after_failures: 3,
      kinds: {},
      monthly_cap_usd: 10,
    });
  });
});
