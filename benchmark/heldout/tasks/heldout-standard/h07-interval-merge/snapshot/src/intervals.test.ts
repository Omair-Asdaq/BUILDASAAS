import { describe, expect, it } from 'vitest';

import { mergeIntervals } from './intervals.js';

describe('mergeIntervals', () => {
  it('merges overlapping intervals', () => {
    expect(
      mergeIntervals([
        [1, 3],
        [2, 6],
        [8, 10],
      ]),
    ).toEqual([
      [1, 6],
      [8, 10],
    ]);
  });

  it('returns nothing for nothing', () => {
    expect(mergeIntervals([])).toEqual([]);
  });
});
