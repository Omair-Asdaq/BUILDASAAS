import { describe, expect, it } from 'vitest';

import { allocate } from './allocate.js';
import { splitInvoice } from './split.js';

describe('splitting', () => {
  it('splits an even amount evenly', () => {
    expect(allocate(1000, [1, 1])).toEqual([500, 500]);
    expect(allocate(900, [1, 2])).toEqual([300, 600]);
  });

  it('gives each payer its share in order', () => {
    expect(
      splitInvoice(1000, [
        { id: 'a', weight: 3 },
        { id: 'b', weight: 1 },
      ]),
    ).toEqual([
      { payerId: 'a', amountMinor: 750 },
      { payerId: 'b', amountMinor: 250 },
    ]);
  });

  it('refuses bad input, naming the field', () => {
    expect(() => allocate(1.5, [1])).toThrow(/totalMinor/);
    expect(() => allocate(100, [])).toThrow(/weights/);
    expect(() => allocate(100, [0, 0])).toThrow(/weights/);
  });
});
