import { describe, expect, it } from 'vitest';
import { summarise } from '../snapshot/src/index.js';

describe('i01-logic-off-by-one acceptance', () => {
  it('case 1: the window includes 2 values', () => {
    expect(summarise([0, 1, 2, 3, 4, 5, 6, 7, 8], 2)).toEqual({"count":2,"total":1});
  });
});
