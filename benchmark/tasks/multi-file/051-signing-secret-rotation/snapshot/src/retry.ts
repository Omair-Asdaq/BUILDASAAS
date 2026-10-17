import { HOUR, MINUTE } from './clock.js';

/** How long to wait after each failed attempt before the next one. */
export const RETRY_DELAYS_MS: readonly number[] = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 8 * HOUR];

/** The first attempt, and one after each delay. */
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/** A server error, a timeout (408), too many requests (429) or no response (0) is worth another try. */
export function isRetryable(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

/** When to try again after `attempts` attempts, the last at `from`; null when they are used up. */
export function retryAt(attempts: number, from: number): number | null {
  if (attempts < 1 || attempts > RETRY_DELAYS_MS.length) {
    return null;
  }
  return from + RETRY_DELAYS_MS[attempts - 1];
}

/** `1m, 5m, 30m, 2h, 8h`. */
export function describeSchedule(): string {
  return RETRY_DELAYS_MS.map((ms) => (ms >= HOUR ? `${String(ms / HOUR)}h` : `${String(ms / MINUTE)}m`)).join(', ');
}
