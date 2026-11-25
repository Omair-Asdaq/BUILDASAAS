import { describe, expect, it } from 'vitest';
import { formatNameV3 } from '../snapshot/src/index.js';

describe('i12-contract-undefined-v3 acceptance', () => {
  it('case 1: a missing surname is an empty suffix (v2)', () => {
    expect(formatNameV3({ first: 'Ada' })).toEqual("Ada");
  });
  it('case 2: both names', () => {
    expect(formatNameV3({ first: 'Ada', last: 'Lovelace' })).toEqual("Ada Lovelace");
  });
});
