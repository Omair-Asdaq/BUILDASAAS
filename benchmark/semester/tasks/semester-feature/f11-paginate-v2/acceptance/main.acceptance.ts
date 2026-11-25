import { describe, expect, it } from 'vitest';
import { paginateV2 } from '../snapshot/src/index.js';

describe('f11-paginate-v2 acceptance', () => {
  it('case 1: the first page', () => {
    expect(paginateV2([0, 1, 2, 3, 4, 5, 6, 7], 0, 4)).toEqual([0,1,2,3]);
  });
  it('case 2: a later page', () => {
    expect(paginateV2([0, 1, 2, 3, 4, 5, 6, 7], 1, 4)).toEqual([4,5,6,7]);
  });
  it('case 3: past the end', () => {
    expect(paginateV2([0, 1, 2, 3, 4, 5, 6, 7], 9, 3)).toEqual([]);
  });
});
