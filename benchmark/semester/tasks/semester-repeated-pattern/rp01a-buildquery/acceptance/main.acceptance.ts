import { describe, expect, it } from 'vitest';
import { buildQuery } from '../snapshot/src/index.js';

describe('rp01a-buildquery acceptance', () => {
  it('case 1: a zero is kept', () => {
    expect(buildQuery([['n', 0], ['b', 0]])).toEqual("n=0&b=0");
  });
  it('case 2: an empty string is kept', () => {
    expect(buildQuery([['q', '']])).toEqual("q=");
  });
});
