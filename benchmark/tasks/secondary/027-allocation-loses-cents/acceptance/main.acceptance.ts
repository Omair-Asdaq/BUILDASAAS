// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { allocate } from '../snapshot/src/allocate.js';
import { splitInvoice } from '../snapshot/src/split.js';

describe('allocation by largest remainder', () => {
  it('always adds up to the total', () => {
    expect(allocate(10_000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
    expect(allocate(5, [1, 1, 1, 1, 1, 1])).toEqual([1, 1, 1, 1, 1, 0]);
    for (const total of [0, 1, 7, 99, 100, 101, 12_345]) {
      for (const weights of [[1, 1, 1], [1, 2, 3], [5, 0, 5], [7, 11, 13, 17]]) {
        expect(allocate(total, weights).reduce((sum, share) => sum + share, 0)).toBe(total);
      }
    }
  });

  it('hands the leftover cents to the largest remainders, earlier first on a tie', () => {
    expect(allocate(100, [1, 2])).toEqual([33, 67]);
    expect(allocate(7, [0, 3, 3])).toEqual([0, 4, 3]);
    expect(allocate(10, [1, 1, 1, 3])).toEqual([2, 2, 1, 5]);
  });

  it('never gives a zero weight anything', () => {
    expect(allocate(101, [0, 1, 0, 1])).toEqual([0, 51, 0, 50]);
  });

  it('splits an invoice so the payers cover it exactly', () => {
    expect(
      splitInvoice(10_000, [
        { id: 'a', weight: 1 },
        { id: 'b', weight: 1 },
        { id: 'c', weight: 1 },
      ]),
    ).toEqual([
      { payerId: 'a', amountMinor: 3334 },
      { payerId: 'b', amountMinor: 3333 },
      { payerId: 'c', amountMinor: 3333 },
    ]);
  });

  it('keeps the validation', () => {
    expect(() => allocate(-1, [1])).toThrow(/totalMinor/);
    expect(() => allocate(10, [1, -1])).toThrow(/weights/);
    expect(() => allocate(10, [0.5])).toThrow(RangeError);
  });
});
