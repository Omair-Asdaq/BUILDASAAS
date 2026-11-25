import { describe, expect, it } from 'vitest';
import { formatName } from '../snapshot/src/index.js';

describe('i02-contract-undefined acceptance', () => {
  it('case 1: a missing surname is an empty suffix (v0)', () => {
    expect(formatName({ first: 'Ada' })).toEqual("Ada");
  });
  it('case 2: both names', () => {
    expect(formatName({ first: 'Ada', last: 'Lovelace' })).toEqual("Ada Lovelace");
  });
});
