import { describe, expect, it } from 'vitest';
import { chunkV2 } from '../snapshot/src/index.js';

describe('f17-chunk-v2 acceptance', () => {
  it('case 1: an exact split', () => {
    expect(chunkV2([1,2,3,4], 2)).toEqual([[1,2],[3,4]]);
  });
  it('case 2: a remainder is kept (v1)', () => {
    expect(chunkV2([0, 1, 2, 3, 4, 5], 2)).toEqual([[0,1],[2,3],[4,5]]);
  });
  it('case 3: an empty list', () => {
    expect(chunkV2([], 3)).toEqual([]);
  });
});
