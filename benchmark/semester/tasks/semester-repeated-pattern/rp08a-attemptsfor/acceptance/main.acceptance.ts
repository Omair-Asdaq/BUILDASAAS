import { describe, expect, it } from 'vitest';
import { attemptsFor } from '../snapshot/src/index.js';

describe('rp08a-attemptsfor acceptance', () => {
  it('case 1: zero retries is one attempt', () => {
    expect(attemptsFor(0)).toEqual(1);
  });
  it('case 2: two retries is three attempts', () => {
    expect(attemptsFor(2)).toEqual(3);
  });
});
