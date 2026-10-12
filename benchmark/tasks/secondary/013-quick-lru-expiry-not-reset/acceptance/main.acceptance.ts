// Hidden acceptance test for 013-quick-lru-expiry-not-reset. Never shown to the agent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import QuickLRU from '../snapshot/index.js';

const START = 1_700_000_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a cached key keeps expiring when it is written twice', () => {
  it('measures the age of a re-written key from the second write', () => {
    const lru = new QuickLRU({ maxSize: 10, maxAge: 150 });
    lru.set('1', 'test');
    vi.advanceTimersByTime(100);
    lru.set('1', 'test');
    vi.advanceTimersByTime(120);
    expect(lru.has('1')).toBe(true);
    vi.advanceTimersByTime(80);
    expect(lru.has('1')).toBe(false);
  });

  it('does not make a twice-written key immortal, even long after', () => {
    const lru = new QuickLRU({ maxSize: 10, maxAge: 100 });
    lru.set('k', 'v');
    lru.set('k', 'v');
    vi.advanceTimersByTime(60_000);
    expect(lru.has('k')).toBe(false);
    expect(lru.get('k')).toBeUndefined();
  });

  it('still expires a key that was written only once', () => {
    const lru = new QuickLRU({ maxSize: 10, maxAge: 100 });
    lru.set('k', 'v');
    vi.advanceTimersByTime(50);
    expect(lru.has('k')).toBe(true);
    vi.advanceTimersByTime(100);
    expect(lru.has('k')).toBe(false);
  });

  it('honours an absolute expiry given for a second write', () => {
    const lru = new QuickLRU({ maxSize: 10 });
    lru.set('k', 'v', { maxAge: START + 1000 });
    vi.advanceTimersByTime(500);
    lru.set('k', 'v', { maxAge: START + 1500 });
    vi.advanceTimersByTime(600);
    expect(lru.has('k')).toBe(true);
    vi.advanceTimersByTime(500);
    expect(lru.has('k')).toBe(false);
  });

  it('lets an explicit Infinity remove the expiry of a cached key', () => {
    const lru = new QuickLRU({ maxSize: 10, maxAge: 100 });
    lru.set('k', 'v');
    vi.advanceTimersByTime(50);
    lru.set('k', 'v', { maxAge: Number.POSITIVE_INFINITY });
    vi.advanceTimersByTime(600_000);
    expect(lru.has('k')).toBe(true);
    expect(lru.get('k')).toBe('v');
  });

  it('drops an expired entry from get and peek', () => {
    const lru = new QuickLRU({ maxSize: 10, maxAge: 100 });
    lru.set('k', 'v');
    vi.advanceTimersByTime(200);
    expect(lru.peek('k')).toBeUndefined();
    expect(lru.get('k')).toBeUndefined();
    expect(lru.size).toBe(0);
  });

  it('returns the value of the most recent write', () => {
    const lru = new QuickLRU({ maxSize: 10, maxAge: 10_000 });
    lru.set('k', 'first');
    lru.set('k', 'second');
    expect(lru.get('k')).toBe('second');
  });
});