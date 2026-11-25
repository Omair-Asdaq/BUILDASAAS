import { describe, expect, it } from 'vitest';
import { toCsvV2 } from '../snapshot/src/index.js';

describe('f13-csv-v2 acceptance', () => {
  it('case 1: a plain row', () => {
    expect(toCsvV2([['a','b'],['c','d']])).toEqual("a,b\nc,d");
  });
  it('case 2: a quoted field with a comma (v1)', () => {
    expect(toCsvV2([['a1','x,y']])).toEqual("a1,\"x,y\"");
  });
  it('case 3: a quoted field with a newline', () => {
    expect(toCsvV2([['a','x\ny']])).toEqual("a,\"x\ny\"");
  });
});
