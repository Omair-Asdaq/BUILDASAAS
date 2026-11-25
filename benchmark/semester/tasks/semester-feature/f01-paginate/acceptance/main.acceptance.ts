import { describe, expect, it } from 'vitest';
import { paginate } from '../snapshot/src/index.js';

describe('f01-paginate acceptance', () => {
  it('case 1: the first page', () => {
    expect(paginate([0, 1, 2, 3, 4, 5, 6], 0, 3)).toEqual([0,1,2]);
  });
  it('case 2: a later page', () => {
    expect(paginate([0, 1, 2, 3, 4, 5, 6], 1, 3)).toEqual([3,4,5]);
  });
  it('case 3: past the end', () => {
    expect(paginate([0, 1, 2, 3, 4, 5, 6], 9, 3)).toEqual([]);
  });
});
