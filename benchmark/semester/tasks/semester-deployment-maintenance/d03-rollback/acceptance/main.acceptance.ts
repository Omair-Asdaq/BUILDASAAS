import { describe, expect, it } from 'vitest';
import { rollbackTarget } from '../snapshot/src/index.js';

describe('d03-rollback acceptance', () => {
  it('case 1: the previous healthy release is chosen (v0)', () => {
    expect(rollbackTarget([{ id: 'r1', healthy: true }, { id: 'r2', healthy: false }, { id: 'r3', healthy: true }], 'r3')).toEqual("r1");
  });
  it('case 2: nothing healthy to roll back to', () => {
    expect(rollbackTarget([{ id: 'r1', healthy: false }], 'r1')).toEqual(null);
  });
});
