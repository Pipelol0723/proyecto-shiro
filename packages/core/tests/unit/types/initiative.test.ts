import { describe, expect, it } from 'vitest';
import { isInitiativeLevel } from '../../../src/types/initiative.js';

describe('isInitiativeLevel', () => {
  it.each(['off', 'low', 'normal', 'high'])('acepta %s', (value) => {
    expect(isInitiativeLevel(value)).toBe(true);
  });

  it.each(['unknown', undefined, 1])('rechaza %j', (value) => {
    expect(isInitiativeLevel(value)).toBe(false);
  });
});
