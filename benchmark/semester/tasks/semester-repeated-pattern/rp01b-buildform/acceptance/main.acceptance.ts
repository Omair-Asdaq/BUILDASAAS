import { describe, expect, it } from 'vitest';
import { buildForm } from '../snapshot/src/index.js';

describe('rp01b-buildform acceptance', () => {
  it('case 1: a zero is kept', () => {
    expect(buildForm([['n', 0], ['b', 1]])).toEqual({"n":"0","b":"1"});
  });
  it('case 2: a false is kept', () => {
    expect(buildForm([['off', false]])).toEqual({"off":"false"});
  });
});
