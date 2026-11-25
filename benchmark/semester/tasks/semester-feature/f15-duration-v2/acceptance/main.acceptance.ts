import { describe, expect, it } from 'vitest';
import { parseDurationV2 } from '../snapshot/src/index.js';

describe('f15-duration-v2 acceptance', () => {
  it('case 1: hours and minutes', () => {
    expect(parseDurationV2('1h31m')).toEqual(5460);
  });
  it('case 2: minutes only', () => {
    expect(parseDurationV2('6m')).toEqual(360);
  });
  it('case 3: seconds only', () => {
    expect(parseDurationV2('4s')).toEqual(4);
  });
});
