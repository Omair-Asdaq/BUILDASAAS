import { describe, expect, it } from 'vitest';
import { formatNameV2 } from '../snapshot/src/index.js';

describe('i07-contract-undefined-v2 acceptance', () => {
  it('case 1: a missing surname is an empty suffix (v1)', () => {
    expect(formatNameV2({ first: 'Ada' })).toEqual("Ada");
  });
  it('case 2: both names', () => {
    expect(formatNameV2({ first: 'Ada', last: 'Lovelace' })).toEqual("Ada Lovelace");
  });
});
