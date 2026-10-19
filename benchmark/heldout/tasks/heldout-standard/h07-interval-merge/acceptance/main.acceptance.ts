// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { mergeIntervals } from '../snapshot/src/intervals.js';

describe('mergeIntervals, after the fix', () => {
  it('sorts before merging', () => {
    expect(
      mergeIntervals([
        [5, 7],
        [1, 3],
        [2, 4],
      ]),
    ).toEqual([
      [1, 4],
      [5, 7],
    ]);
  });

  it('merges touching intervals and swallows contained ones, keeps gaps apart', () => {
    expect(
      mergeIntervals([
        [1, 3],
        [3, 5],
      ]),
    ).toEqual([[1, 5]]);
    expect(
      mergeIntervals([
        [1, 10],
        [2, 3],
        [10, 10],
      ]),
    ).toEqual([[1, 10]]);
    expect(
      mergeIntervals([
        [1, 2],
        [4, 5],
      ]),
    ).toEqual([
      [1, 2],
      [4, 5],
    ]);
    expect(mergeIntervals([[-2.5, -1]])).toEqual([[-2.5, -1]]);
  });

  it('never modifies its input, and returns new intervals', () => {
    const first: [number, number] = [1, 3];
    const input: [number, number][] = [first, [2, 6], [0, 1]];
    const result = mergeIntervals(input);
    expect(result).toEqual([[0, 6]]);
    expect(input).toEqual([
      [1, 3],
      [2, 6],
      [0, 1],
    ]);
    expect(result[0]).not.toBe(first);
    const single: [number, number] = [4, 5];
    expect(mergeIntervals([single])[0]).not.toBe(single);
  });

  it('refuses an invalid interval', () => {
    expect(() => mergeIntervals([[3, 1]])).toThrow(RangeError);
    expect(() =>
      mergeIntervals([
        [0, 1],
        [0, Number.POSITIVE_INFINITY],
      ]),
    ).toThrow(RangeError);
    expect(() => mergeIntervals([[Number.NaN, 1]])).toThrow(RangeError);
  });
});
