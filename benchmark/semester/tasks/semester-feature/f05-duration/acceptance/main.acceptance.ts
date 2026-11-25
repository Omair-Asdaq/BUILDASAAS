import { describe, expect, it } from 'vitest';
import { parseDuration } from '../snapshot/src/index.js';

describe('f05-duration acceptance', () => {
  it('case 1: hours and minutes', () => {
    expect(parseDuration('1h30m')).toEqual(5400);
  });
  it('case 2: minutes only', () => {
    expect(parseDuration('5m')).toEqual(300);
  });
  it('case 3: seconds only', () => {
    expect(parseDuration('3s')).toEqual(3);
  });
});
