import { describe, expect, it } from 'vitest';
import { prorateV2 } from '../snapshot/src/index.js';

describe('f18-prorate-v2 acceptance', () => {
  it('case 1: a half period', () => {
    expect(prorateV2(100, 15, 30)).toEqual(50);
  });
  it('case 2: a fractional result is rounded to cents (v1)', () => {
    expect(prorateV2(11, 7, 30)).toEqual(2.57);
  });
});
