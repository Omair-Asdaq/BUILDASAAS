import { MINUTE, SECOND } from './clock.js';

export interface LimitDecision {
  readonly allowed: boolean;
  /** What the account has taken in the current window, after this request. */
  readonly used: number;
  readonly windowStart: number;
}

/** What a client is told about its limit. */
export interface LimitState {
  readonly limit: number;
  readonly remaining: number;
  /** Whole seconds until the current window ends, rounded up. */
  readonly resetSeconds: number;
}

/** The start of the calendar minute `now` falls in. */
export function windowStartOf(now: number): number {
  return now - (now % MINUTE);
}

/** The headers that tell a client its limit; `retry` adds `Retry-After` for a refused request. */
export function limitHeaders(state: LimitState, retry = false): Record<string, string> {
  const headers: Record<string, string> = {
    'ratelimit-limit': String(state.limit),
    'ratelimit-remaining': String(state.remaining),
    'ratelimit-reset': String(state.resetSeconds),
  };
  if (retry) {
    headers['retry-after'] = String(state.resetSeconds);
  }
  return headers;
}

/**
 * A fixed-window limit per key: each window is one calendar minute, and a request takes its cost from the
 * key's limit for that window. A request that would go past the limit is refused and takes nothing.
 */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, { start: number; used: number }>();

  take(key: string, cost: number, limit: number, now: number): LimitDecision {
    const start = windowStartOf(now);
    const used = this.usedIn(key, now);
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

  /** The key's state against `limit` at `now`, without taking anything. */
  state(key: string, limit: number, now: number): LimitState {
    const end = windowStartOf(now) + MINUTE;
    return {
      limit,
      remaining: Math.max(0, limit - this.usedIn(key, now)),
      resetSeconds: Math.ceil((end - now) / SECOND),
    };
  }

  reset(key: string): void {
    this.windows.delete(key);
  }
}
