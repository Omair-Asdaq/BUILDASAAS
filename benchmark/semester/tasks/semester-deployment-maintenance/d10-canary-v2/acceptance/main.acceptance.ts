import { describe, expect, it } from 'vitest';
import { canaryPercentV2 } from '../snapshot/src/index.js';

describe('d10-canary-v2 acceptance', () => {
  it('case 1: an intermediate step is honoured (v1)', () => {
    expect(canaryPercentV2(1, [5, 11, 50])).toEqual(11);
  });
  it('case 2: past the last step is 100%', () => {
    expect(canaryPercentV2(9, [5, 50])).toEqual(100);
  });
  it('case 3: a negative step is 0%', () => {
    expect(canaryPercentV2(-1, [5, 50])).toEqual(0);
  });
});
