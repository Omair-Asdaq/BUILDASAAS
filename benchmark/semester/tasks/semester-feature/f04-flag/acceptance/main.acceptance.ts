import { describe, expect, it } from 'vitest';
import { isEnabled } from '../snapshot/src/index.js';

describe('f04-flag acceptance', () => {
  it('case 1: nobody is in a 0% rollout', () => {
    expect(isEnabled('user-0', 0)).toEqual(false);
  });
  it('case 2: everybody is in a 100% rollout', () => {
    expect(isEnabled('user-0', 100)).toEqual(true);
  });
  it('case 3: a deterministic bucket decides 50%', () => {
    expect(isEnabled('user-0', 50)).toEqual(false);
  });
});
