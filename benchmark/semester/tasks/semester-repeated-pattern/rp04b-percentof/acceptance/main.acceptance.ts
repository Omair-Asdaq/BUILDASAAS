import { describe, expect, it } from 'vitest';
import { percentOf } from '../snapshot/src/index.js';

describe('rp04b-percentof acceptance', () => {
  it('case 1: 7.5% of 19.99 is 1.50', () => {
    expect(percentOf(19.99, 7.5)).toEqual(1.5);
  });
});
