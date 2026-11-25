import { describe, expect, it } from 'vitest';
import { countInclusive } from '../snapshot/src/index.js';

describe('rp10a-countinclusive acceptance', () => {
  it('case 1: 1..3 is three values', () => {
    expect(countInclusive(1, 3)).toEqual(3);
  });
});
