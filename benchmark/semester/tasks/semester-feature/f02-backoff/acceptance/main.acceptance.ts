import { describe, expect, it } from 'vitest';
import { retryDelay } from '../snapshot/src/index.js';

describe('f02-backoff acceptance', () => {
  it('case 1: the first retry waits 100ms', () => {
    expect(retryDelay(1)).toEqual(100);
  });
  it('case 2: retry 2 waits 200ms', () => {
    expect(retryDelay(2)).toEqual(200);
  });
  it('case 3: the ceiling is 5s', () => {
    expect(retryDelay(20)).toEqual(5000);
  });
});
