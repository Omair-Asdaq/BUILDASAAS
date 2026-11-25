import { describe, expect, it } from 'vitest';
import { isEnabledV2 } from '../snapshot/src/index.js';

describe('f14-flag-v2 acceptance', () => {
  it('case 1: nobody is in a 0% rollout', () => {
    expect(isEnabledV2('user-1', 0)).toEqual(false);
  });
  it('case 2: everybody is in a 100% rollout', () => {
    expect(isEnabledV2('user-1', 100)).toEqual(true);
  });
  it('case 3: a deterministic bucket decides 50%', () => {
    expect(isEnabledV2('user-1', 50)).toEqual(false);
  });
});
