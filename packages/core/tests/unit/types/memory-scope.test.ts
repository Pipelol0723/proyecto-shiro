import { describe, expect, it } from 'vitest';
import { isActivityMode } from '../../../src/types/activity.js';
import { isMemoryScope } from '../../../src/types/memory-scope.js';

describe('isMemoryScope', () => {
  it.each(['private', 'public'])('acepta %s', (value) => {
    expect(isMemoryScope(value)).toBe(true);
  });

  it.each(['shared', '', undefined, null, 1])('rechaza %j', (value) => {
    expect(isMemoryScope(value)).toBe(false);
  });
});

describe('isActivityMode', () => {
  it.each(['none', 'gaming', 'streaming'])('acepta %s', (value) => {
    expect(isActivityMode(value)).toBe(true);
  });

  it.each(['live', '', undefined, null, 0])('rechaza %j', (value) => {
    expect(isActivityMode(value)).toBe(false);
  });
});
