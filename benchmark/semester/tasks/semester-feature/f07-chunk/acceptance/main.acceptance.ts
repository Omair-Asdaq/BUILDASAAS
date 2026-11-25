import { describe, expect, it } from 'vitest';
import { chunk } from '../snapshot/src/index.js';

describe('f07-chunk acceptance', () => {
  it('case 1: an exact split', () => {
    expect(chunk([1,2,3,4], 2)).toEqual([[1,2],[3,4]]);
  });
  it('case 2: a remainder is kept (v0)', () => {
    expect(chunk([0, 1, 2, 3, 4], 2)).toEqual([[0,1],[2,3],[4]]);
  });
  it('case 3: an empty list', () => {
    expect(chunk([], 3)).toEqual([]);
  });
});
