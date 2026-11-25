import { describe, expect, it } from 'vitest';
import { isPostalCode } from '../snapshot/src/index.js';

describe('rp05a-ispostalcode acceptance', () => {
  it('case 1: a trailing suffix is rejected', () => {
    expect(isPostalCode('12345x')).toEqual(false);
  });
  it('case 2: exactly five digits passes', () => {
    expect(isPostalCode('12345')).toEqual(true);
  });
});
