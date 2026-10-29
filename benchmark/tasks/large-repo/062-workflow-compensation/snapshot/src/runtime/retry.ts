import { codeOf } from '../errors.js';
import type { RetryPolicy } from '../definition/types.js';

/**
 * The wait before attempt `attempt` (2 for the first retry): `initialDelayMs`, doubled for every earlier
 * retry with exponential backoff, never more than `maxDelayMs`.
 */
export function delayBefore(policy: RetryPolicy, attempt: number): number {
  if (attempt < 2) {
    return 0;
  }
  const raw = policy.backoff === 'exponential' ? policy.initialDelayMs * 2 ** (attempt - 2) : policy.initialDelayMs;
  return policy.maxDelayMs === undefined ? raw : Math.min(raw, policy.maxDelayMs);
}

/** Whether a failure after `attemptsMade` attempts may be retried under `policy`. */
export function canRetry(policy: RetryPolicy, attemptsMade: number, error: unknown): boolean {
  const code = codeOf(error);
  if (code !== null && (policy.nonRetryable ?? []).includes(code)) {
    return false;
  }
  return attemptsMade < policy.maxAttempts;
}
