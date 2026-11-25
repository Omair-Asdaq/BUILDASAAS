import { describe, expect, it } from 'vitest';
import { sumInclusive } from '../snapshot/src/index.js';

describe('rp10b-suminclusive acceptance', () => {
  it('case 1: 1..3 sums to six', () => {
    expect(sumInclusive(1, 3)).toEqual(6);
  });
});
