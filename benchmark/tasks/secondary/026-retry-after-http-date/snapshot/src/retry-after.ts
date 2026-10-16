/** The longest wait the client will ever honour, in milliseconds. */
export const MAX_RETRY_DELAY_MS = 3_600_000;

/**
 * The wait a `Retry-After` header asks for, in milliseconds, or `null` when it asks for nothing usable.
 * `now` is the current time in epoch milliseconds.
 */
export function retryAfterMs(header: string | null, now: number): number | null {
  if (header === null || header.trim() === '') {
    return null;
  }
  const seconds = Number(header);
  return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
}
