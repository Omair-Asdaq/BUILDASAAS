import { HOUR, SECOND, formatDuration } from './clock.js';
import { QueueError } from './errors.js';

export interface BackoffPolicy {
  /** The wait after the first failed attempt. */
  readonly baseMs: number;
  /** No wait is longer than this. */
  readonly capMs: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = { baseMs: 10 * SECOND, capMs: HOUR };

export function validateBackoff(policy: BackoffPolicy): void {
  if (!Number.isSafeInteger(policy.baseMs) || policy.baseMs < 1 || !Number.isSafeInteger(policy.capMs) || policy.capMs < policy.baseMs) {
    throw new QueueError('invalid_option', 'a backoff has a whole base of at least 1ms and a cap no smaller than it');
  }
}

/** The wait after `attempts` failed attempts: the base, doubled for each attempt after the first, capped. */
export function backoffMs(policy: BackoffPolicy, attempts: number): number {
  return Math.min(policy.capMs, policy.baseMs * 2 ** Math.max(0, attempts - 1));
}

/** `10s, 20s, 40s`: the waits between `maxAttempts` attempts. */
export function describeBackoff(policy: BackoffPolicy, maxAttempts: number): string {
  const waits: string[] = [];
  for (let attempts = 1; attempts < maxAttempts; attempts += 1) {
    waits.push(formatDuration(backoffMs(policy, attempts)));
  }
  return waits.join(', ');
}
