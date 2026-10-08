import { describe, expect, it } from 'vitest';
import { calibrate, cohenKappa } from './index.js';

describe('cohen kappa', () => {
  it('is 1 for perfect agreement', () => {
    expect(cohenKappa(['a', 'a', 'b', 'b'], ['a', 'a', 'b', 'b'])).toBe(1);
  });

  it('is 0 for chance-level agreement', () => {
    expect(cohenKappa(['a', 'p'], ['p', 'p'])).toBe(0);
  });

  it('rejects mismatched lengths', () => {
    expect(() => cohenKappa(['a'], ['a', 'b'])).toThrow(/equal length/);
  });

  it('reports agreement and sample size', () => {
    const report = calibrate(['a', 'b', 'a'], ['a', 'a', 'a']);
    expect(report.sample).toBe(3);
    expect(report.agreement).toBeCloseTo(2 / 3);
  });
});
