import { describe, expect, it } from 'vitest';
import { toCsv } from '../snapshot/src/index.js';

describe('f03-csv acceptance', () => {
  it('case 1: a plain row', () => {
    expect(toCsv([['a','b'],['c','d']])).toEqual("a,b\nc,d");
  });
  it('case 2: a quoted field with a comma (v0)', () => {
    expect(toCsv([['a0','x,y']])).toEqual("a0,\"x,y\"");
  });
  it('case 3: a quoted field with a newline', () => {
    expect(toCsv([['a','x\ny']])).toEqual("a,\"x\ny\"");
  });
});
