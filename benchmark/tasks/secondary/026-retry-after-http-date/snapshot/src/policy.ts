import { retryAfterMs } from './retry-after.js';

export const MAX_ATTEMPTS = 5;

/**
 * The delay before retry number `attempt` (counting from 0) of a failed request, or `null` to give up.
 * A 429 or a 5xx is retried; the server's `Retry-After` wins over the client's own back-off.
 */
export function nextDelayMs(status: number, retryAfter: string | null, attempt: number, now: number): number | null {
  if (attempt >= MAX_ATTEMPTS || (status !== 429 && status < 500)) {
    return null;
  }
  return retryAfterMs(retryAfter, now) ?? Math.min(30_000, 500 * 2 ** attempt);
}
