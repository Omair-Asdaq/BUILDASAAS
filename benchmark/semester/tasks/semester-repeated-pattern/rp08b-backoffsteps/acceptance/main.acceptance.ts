import { describe, expect, it } from 'vitest';
import { backoffSteps } from '../snapshot/src/index.js';

describe('rp08b-backoffsteps acceptance', () => {
  it('case 1: one retry has two steps', () => {
    expect(backoffSteps(1)).toEqual([100,200]);
  });
});
