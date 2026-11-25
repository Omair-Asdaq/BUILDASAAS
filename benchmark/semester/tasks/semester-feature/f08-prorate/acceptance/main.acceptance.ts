import { describe, expect, it } from 'vitest';
import { prorate } from '../snapshot/src/index.js';

describe('f08-prorate acceptance', () => {
  it('case 1: a half period', () => {
    expect(prorate(100, 15, 30)).toEqual(50);
  });
  it('case 2: a fractional result is rounded to cents (v0)', () => {
    expect(prorate(10, 7, 30)).toEqual(2.33);
  });
});
