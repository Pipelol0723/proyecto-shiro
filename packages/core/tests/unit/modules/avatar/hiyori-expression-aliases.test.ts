import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CharacterLoader } from '../../../../src/character/character-loader.js';
import { Logger } from '../../../../src/core/logger.js';
import { HIYORI_EXPRESSION_ALIASES } from '../../../../src/modules/avatar/hiyori-expression-aliases.js';
import { EMOTIONS } from '../../../../src/types/emotions.js';

const DEFAULT_CHARACTER_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../src/character/characters/default.yaml',
);

describe('alias de expresiones de Hiyori', () => {
  it('las expresiones nuevas tienen equivalente en el modelo provisional', () => {
    expect(HIYORI_EXPRESSION_ALIASES).toMatchObject({
      surprise: 'surprise',
      happy: 'smile',
      shy: 'default',
      sleepy: 'default',
    });
  });

  it('toda expresión que pide el personaje por defecto tiene alias', () => {
    const character = new CharacterLoader({ logger: new Logger('error') }).loadFromFile(
      DEFAULT_CHARACTER_PATH,
    );
    for (const emotion of EMOTIONS) {
      const expression = character.emotions?.[emotion]?.avatar_expression;
      expect(expression, `falta avatar_expression en ${emotion}`).toBeTypeOf('string');
      expect(Object.keys(HIYORI_EXPRESSION_ALIASES), emotion).toContain(expression);
    }
  });
});
