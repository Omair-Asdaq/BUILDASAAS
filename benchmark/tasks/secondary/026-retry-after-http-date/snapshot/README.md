# http-retry-policy

- `retryAfterMs(header, now)` reads a `Retry-After` header (delay-seconds or an HTTP date) and gives the
  wait in milliseconds, capped at `MAX_RETRY_DELAY_MS`, or `null` when the header gives no usable hint.
- `nextDelayMs(status, retryAfter, attempt, now)` is the delay before the next attempt, or `null` to
  give up.
