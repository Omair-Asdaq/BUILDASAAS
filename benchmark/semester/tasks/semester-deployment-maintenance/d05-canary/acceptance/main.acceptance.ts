import { describe, expect, it } from 'vitest';
import { canaryPercent } from '../snapshot/src/index.js';

describe('d05-canary acceptance', () => {
  it('case 1: an intermediate step is honoured (v0)', () => {
    expect(canaryPercent(1, [5, 10, 50])).toEqual(10);
  });
  it('case 2: past the last step is 100%', () => {
    expect(canaryPercent(9, [5, 50])).toEqual(100);
  });
  it('case 3: a negative step is 0%', () => {
    expect(canaryPercent(-1, [5, 50])).toEqual(0);
  });
});
