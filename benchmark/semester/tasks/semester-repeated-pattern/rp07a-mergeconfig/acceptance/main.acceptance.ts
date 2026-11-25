import { describe, expect, it } from 'vitest';
import { mergeConfig } from '../snapshot/src/index.js';

describe('rp07a-mergeconfig acceptance', () => {
  it('case 1: nested keys survive', () => {
    expect(mergeConfig({ db: { host: 'a', port: 1 } }, { db: { port: 2 } })).toEqual({"db":{"host":"a","port":2}});
  });
});
