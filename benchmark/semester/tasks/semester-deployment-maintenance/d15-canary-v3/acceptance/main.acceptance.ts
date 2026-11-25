import { describe, expect, it } from 'vitest';
import { canaryPercentV3 } from '../snapshot/src/index.js';

describe('d15-canary-v3 acceptance', () => {
  it('case 1: an intermediate step is honoured (v2)', () => {
    expect(canaryPercentV3(1, [5, 12, 50])).toEqual(12);
  });
  it('case 2: past the last step is 100%', () => {
    expect(canaryPercentV3(9, [5, 50])).toEqual(100);
  });
  it('case 3: a negative step is 0%', () => {
    expect(canaryPercentV3(-1, [5, 50])).toEqual(0);
  });
});
