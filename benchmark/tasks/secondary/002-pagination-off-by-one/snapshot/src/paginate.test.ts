import { describe, expect, it } from 'vitest';
import { paginate } from './paginate.js';

const items = ['a', 'b', 'c', 'd', 'e', 'f'];

describe('paginate', () => {
  it('reports a whole number of pages when the count divides evenly', () => {
    expect(paginate(items, 3, 1).totalPages).toBe(2);
    expect(paginate(items, 3, 2).items).toEqual(['d', 'e', 'f']);
  });

  it('reports a final partial page', () => {
    expect(paginate(items, 4, 2).items).toEqual(['e', 'f']);
    expect(paginate(items, 4, 2).totalPages).toBe(2);
  });

  it('returns an empty page beyond the end', () => {
    expect(paginate(items, 4, 9).items).toEqual([]);
  });
});
