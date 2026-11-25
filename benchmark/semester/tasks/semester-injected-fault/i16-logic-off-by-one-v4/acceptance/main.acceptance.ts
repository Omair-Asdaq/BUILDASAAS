import { describe, expect, it } from 'vitest';
import { summariseV4 } from '../snapshot/src/index.js';

describe('i16-logic-off-by-one-v4 acceptance', () => {
  it('case 1: the window includes 5 values', () => {
    expect(summariseV4([3, 4, 5, 6, 7, 8, 9, 10, 11], 5)).toEqual({"count":5,"total":25});
  });
});
