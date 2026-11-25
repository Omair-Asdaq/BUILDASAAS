import { describe, expect, it } from 'vitest';
import { summariseV2 } from '../snapshot/src/index.js';

describe('i06-logic-off-by-one-v2 acceptance', () => {
  it('case 1: the window includes 3 values', () => {
    expect(summariseV2([1, 2, 3, 4, 5, 6, 7, 8, 9], 3)).toEqual({"count":3,"total":6});
  });
});
