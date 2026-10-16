# A `Retry-After` date makes the client retry in a tight loop

`snapshot/` is the retry policy of an HTTP client: `src/retry-after.ts` reads the `Retry-After` header,
`src/policy.ts` decides the delay before the next attempt, `src/policy.test.ts` is the existing suite,
and `README.md` documents the API.

The report:

> When the API answers `503` with `Retry-After: Wed, 21 Oct 2026 07:28:00 GMT`, the client retries
> immediately, over and over, until it runs out of attempts. `Retry-After: 120` works. We also saw a
> proxy send `Retry-After: -1`, and the client scheduled a negative delay.

What must hold for `retryAfterMs(header, now)` after your change (`now` is epoch milliseconds):

1. `null`, the empty string and whitespace give `null` (no hint).
2. After trimming, a value of ASCII digits only is a number of seconds: the result is that many seconds
   in milliseconds.
3. A value in RFC 9110's IMF-fixdate form — a three-letter day name, a comma, a space, a two-digit day,
   a three-letter English month, a four-digit year, `HH:MM:SS` and `GMT`, as in
   `Sun, 06 Nov 1994 08:49:37 GMT` — is a moment: the result is that moment minus `now`, and a moment
   that has already passed gives `0`.
4. Anything else gives `null`: a negative number, a fraction such as `1.5`, a value with a unit such as
   `10s`, another date format such as ISO 8601, or text. The policy then falls back to its own back-off.
5. A non-null result is never more than `MAX_RETRY_DELAY_MS`, and never `NaN`.
6. `nextDelayMs` is unchanged in what it decides: give up after `MAX_ATTEMPTS` or on a status that is
   neither 429 nor 5xx; otherwise the server's hint, or the back-off when there is none. Keep the public
   API, and the existing suite keeps passing.

The hidden acceptance suite is applied after your change. A fix that special-cases its inputs will not
pass it. State which line you changed and why.
