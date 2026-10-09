// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { paginate } from '../snapshot/src/paginate.js';

const items = Array.from({ length: 10 }, (_, index) => index + 1);

describe('paginate, held out', () => {
  it('computes the page count with the final partial page included', () => {
    expect(paginate(items, 3, 1).totalPages).toBe(4);
    expect(paginate(items, 3, 4).items).toEqual([10]);
  });

  it('is exact when the count divides evenly', () => {
    expect(paginate(items, 5, 2).totalPages).toBe(2);
    expect(paginate(items, 5, 2).items).toEqual([6, 7, 8, 9, 10]);
  });

  it('rejects an invalid page size', () => {
    expect(() => paginate(items, 0, 1)).toThrow();
  });
});
