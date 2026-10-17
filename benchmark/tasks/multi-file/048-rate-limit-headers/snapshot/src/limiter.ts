import { MINUTE } from './clock.js';

export interface LimitDecision {
  readonly allowed: boolean;
  /** What the account has taken in the current window, after this request. */
  readonly used: number;
  readonly windowStart: number;
}

/** The start of the calendar minute `now` falls in. */
export function windowStartOf(now: number): number {
  return now - (now % MINUTE);
}

/**
 * A fixed-window limit per key: each window is one calendar minute, and a request takes its cost from the
 * key's limit for that window. A request that would go past the limit is refused and takes nothing.
 */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, { start: number; used: number }>();

  take(key: string, cost: number, limit: number, now: number): LimitDecision {
    const start = windowStartOf(now);
    const current = this.windows.get(key);
    const used = current !== undefined && current.start === start ? current.used : 0;
    if (used + cost > limit) {
      return { allowed: false, used, windowStart: start };
    }
    this.windows.set(key, { start, used: used + cost });
    return { allowed: true, used: used + cost, windowStart: start };
  }

  /** What the key has taken in the window `now` falls in. */
  usedIn(key: string, now: number): number {
    const current = this.windows.get(key);
    return current !== undefined && current.start === windowStartOf(now) ? current.used : 0;
  }

  reset(key: string): void {
    this.windows.delete(key);
  }
}
