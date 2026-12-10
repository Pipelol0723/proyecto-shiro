/**
 * La config real del repo (`config/modules.config.yaml`) pasa la validación
 * estricta del bloque `notices:` y dice los valores de partida a la vista:
 * una errata al documentarlo no llega a nadie.
 */

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Logger } from '@proyecto-shiro/core';
import { ConfigLoader, parseNoticesConfig } from '@proyecto-shiro/core/node';

describe('config/modules.config.yaml', () => {
  it('pide la notificación del sistema desde la importancia normal, con su texto', () => {
    const path = fileURLToPath(
      new URL('../../../../../config/modules.config.yaml', import.meta.url),
    );
    const config = new ConfigLoader({ logger: new Logger('error') }).loadModulesConfig(path);
    expect(config.notices).toEqual({
      desktop: { enabled: true, min_importance: 'normal', show_text: true },
    });
    expect(parseNoticesConfig(config.notices)).toStrictEqual(parseNoticesConfig(undefined));
  });
});
