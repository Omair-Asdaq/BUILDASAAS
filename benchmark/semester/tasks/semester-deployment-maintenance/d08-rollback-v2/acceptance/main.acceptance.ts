import { describe, expect, it } from 'vitest';
import { rollbackTargetV2 } from '../snapshot/src/index.js';

describe('d08-rollback-v2 acceptance', () => {
  it('case 1: the previous healthy release is chosen (v1)', () => {
    expect(rollbackTargetV2([{ id: 'r1', healthy: true }, { id: 'r2', healthy: false }, { id: 'r3', healthy: true }], 'r3')).toEqual("r1");
  });
  it('case 2: nothing healthy to roll back to', () => {
    expect(rollbackTargetV2([{ id: 'r1', healthy: false }], 'r1')).toEqual(null);
  });
});
