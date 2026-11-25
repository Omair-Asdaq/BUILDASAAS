import { describe, expect, it } from 'vitest';
import { isPromoCode } from '../snapshot/src/index.js';

describe('rp05b-ispromocode acceptance', () => {
  it('case 1: a trailing suffix is rejected', () => {
    expect(isPromoCode('ABC12x')).toEqual(false);
  });
  it('case 2: exactly the code passes', () => {
    expect(isPromoCode('ABC12')).toEqual(true);
  });
});
