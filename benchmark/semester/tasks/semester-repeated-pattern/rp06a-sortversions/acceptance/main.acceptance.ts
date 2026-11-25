import { describe, expect, it } from 'vitest';
import { sortVersions } from '../snapshot/src/index.js';

describe('rp06a-sortversions acceptance', () => {
  it('case 1: 2.10 is after 2.9', () => {
    expect(sortVersions(['2.10', '2.9', '2.1'])).toEqual(["2.1","2.9","2.10"]);
  });
});
