import { describe, expect, it } from 'vitest';
import { deepMergeV2 } from '../snapshot/src/index.js';

describe('f19-deep-merge-v2 acceptance', () => {
  it('case 1: nested keys are kept (v1)', () => {
    expect(deepMergeV2({ db: { host: 'a', port: 2 }, x: 1 }, { db: { port: 9 } })).toEqual({"db":{"host":"a","port":9},"x":1});
  });
  it('case 2: arrays replace', () => {
    expect(deepMergeV2({ a: [1, 2] }, { a: [3] })).toEqual({"a":[3]});
  });
});
