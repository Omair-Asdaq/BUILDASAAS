import { describe, expect, it } from 'vitest';
import { mergeHeaders } from '../snapshot/src/index.js';

describe('rp07b-mergeheaders acceptance', () => {
  it('case 1: a case-insensitive override replaces the header', () => {
    expect(mergeHeaders({ 'Content-Type': 'a' }, { 'content-type': 'b' })).toEqual({"content-type":"b"});
  });
});
