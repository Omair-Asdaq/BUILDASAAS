// Hidden acceptance test for 009-token-bucket-limiter. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { createLimiter } from '../snapshot/src/limiter.js';

function clock(): { now: () => number; advance: (ms: number) => void } {
  let t = 0;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe('token bucket rate limiter', () => {
  it('starts a key full and refuses once it is drained', () => {
    const c = clock();
    const limiter = createLimiter({ capacity: 2, refillPerSecond: 1, now: c.now });
    expect(limiter.tryTake('k')).toBe(true);
    expect(limiter.tryTake('k')).toBe(true);
    expect(limiter.tryTake('k')).toBe(false);
  });

  it('refills continuously and never exceeds capacity', () => {
    const c = clock();
    const limiter = createLimiter({ capacity: 2, refillPerSecond: 5, now: c.now });
    limiter.tryTake('k');
    limiter.tryTake('k');
    expect(limiter.tryTake('k')).toBe(false);
    c.advance(200);
    expect(limiter.tryTake('k')).toBe(true);
    expect(limiter.tryTake('k')).toBe(false);
    c.advance(60000);
    expect(limiter.tryTake('k')).toBe(true);
    expect(limiter.tryTake('k')).toBe(true);
    expect(limiter.tryTake('k')).toBe(false);
  });

  it('keeps the buckets of different keys independent', () => {
    const c = clock();
    const limiter = createLimiter({ capacity: 1, refillPerSecond: 1, now: c.now });
    expect(limiter.tryTake('a')).toBe(true);
    expect(limiter.tryTake('a')).toBe(false);
    expect(limiter.tryTake('b')).toBe(true);
    expect(limiter.tryTake('b')).toBe(false);
  });

  it('rejects a capacity or refill rate that cannot describe a bucket', () => {
    const now = (): number => 0;
    expect(() => createLimiter({ capacity: 0, refillPerSecond: 1, now })).toThrow(RangeError);
    expect(() => createLimiter({ capacity: 0, refillPerSecond: 1, now })).toThrow(/capacity/);
    expect(() => createLimiter({ capacity: 1.5, refillPerSecond: 1, now })).toThrow(/capacity/);
    expect(() => createLimiter({ capacity: 1, refillPerSecond: 0, now })).toThrow(/refillPerSecond/);
    expect(() => createLimiter({ capacity: 1, refillPerSecond: Number.POSITIVE_INFINITY, now })).toThrow(/refillPerSecond/);
  });
});