import { describe, expect, it } from 'vitest';
import { summariseV3 } from '../snapshot/src/index.js';

describe('i11-logic-off-by-one-v3 acceptance', () => {
  it('case 1: the window includes 4 values', () => {
    expect(summariseV3([2, 3, 4, 5, 6, 7, 8, 9, 10], 4)).toEqual({"count":4,"total":14});
  });
});
