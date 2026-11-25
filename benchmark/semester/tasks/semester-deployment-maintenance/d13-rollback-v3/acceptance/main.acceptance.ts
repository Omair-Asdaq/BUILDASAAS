import { describe, expect, it } from 'vitest';
import { rollbackTargetV3 } from '../snapshot/src/index.js';

describe('d13-rollback-v3 acceptance', () => {
  it('case 1: the previous healthy release is chosen (v2)', () => {
    expect(rollbackTargetV3([{ id: 'r1', healthy: true }, { id: 'r2', healthy: false }, { id: 'r3', healthy: true }], 'r3')).toEqual("r1");
  });
  it('case 2: nothing healthy to roll back to', () => {
    expect(rollbackTargetV3([{ id: 'r1', healthy: false }], 'r1')).toEqual(null);
  });
});
