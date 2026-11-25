import { describe, expect, it } from 'vitest';
import { retryDelayV2 } from '../snapshot/src/index.js';

describe('f12-backoff-v2 acceptance', () => {
  it('case 1: the first retry waits 100ms', () => {
    expect(retryDelayV2(1)).toEqual(100);
  });
  it('case 2: retry 3 waits 400ms', () => {
    expect(retryDelayV2(3)).toEqual(400);
  });
  it('case 3: the ceiling is 5s', () => {
    expect(retryDelayV2(20)).toEqual(5000);
  });
});
