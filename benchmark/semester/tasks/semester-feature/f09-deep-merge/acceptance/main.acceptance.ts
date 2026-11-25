import { describe, expect, it } from 'vitest';
import { deepMerge } from '../snapshot/src/index.js';

describe('f09-deep-merge acceptance', () => {
  it('case 1: nested keys are kept (v0)', () => {
    expect(deepMerge({ db: { host: 'a', port: 1 }, x: 1 }, { db: { port: 9 } })).toEqual({"db":{"host":"a","port":9},"x":1});
  });
  it('case 2: arrays replace', () => {
    expect(deepMerge({ a: [1, 2] }, { a: [3] })).toEqual({"a":[3]});
  });
});
