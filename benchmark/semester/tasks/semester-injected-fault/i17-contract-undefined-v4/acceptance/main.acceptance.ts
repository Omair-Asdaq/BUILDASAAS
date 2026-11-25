import { describe, expect, it } from 'vitest';
import { formatNameV4 } from '../snapshot/src/index.js';

describe('i17-contract-undefined-v4 acceptance', () => {
  it('case 1: a missing surname is an empty suffix (v3)', () => {
    expect(formatNameV4({ first: 'Ada' })).toEqual("Ada");
  });
  it('case 2: both names', () => {
    expect(formatNameV4({ first: 'Ada', last: 'Lovelace' })).toEqual("Ada Lovelace");
  });
});
