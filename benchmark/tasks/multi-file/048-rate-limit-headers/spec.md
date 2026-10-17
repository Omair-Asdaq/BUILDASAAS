# Clients cannot see their rate limit

`snapshot/` is the request pipeline of our API gateway: API keys, accounts and their tiers, routing, the
per-minute rate limit, the response cache, metrics and the access log. It has its own suite (`npm test`), and
its README describes how a request is handled today.

Integrators only find out about the limit when they get a `429`, and then retry at once. Two enterprise
customers have contracts with a limit that differs from their tier's, which we can't configure. We want the
standard rate-limit headers, a `Retry-After` on `429`, and per-account limits.

What must hold after your change:

1. Every response to a request with a valid key, for an account that is not suspended, carries three
   headers. This includes a `200`, a `404` for an unknown route, a cached response and a `429`.
   - `RateLimit-Limit`: the account's limit, in requests per minute.
   - `RateLimit-Remaining`: what is left of that limit in the current window after this request, never below
     0. A request that is refused, or that takes nothing (a cache hit, a `404`), leaves it as it was.
   - `RateLimit-Reset`: the whole seconds until the current window ends, rounded up (`60` at the very start
     of a window).

   Values are decimal strings, like every header value.
2. A `429` also carries `Retry-After`, with the same value as `RateLimit-Reset`.
3. A `401` (no key, a wrong one or a revoked one) and a `403` (a suspended account) carry none of these
   headers.
4. `accounts.setLimit(accountId, requestsPerMinute)` sets a contract limit for one account that replaces
   its tier's limit, for the limit itself and in the headers. `null` removes it, so the tier's limit applies
   again. A limit is a whole number of at least 1; anything else is refused with a `GatewayError` coded
   `invalid_limit`. An unknown account is refused as it already is.
5. Changing an account's tier still takes effect at once, and a contract limit, while set, wins over the
   tier.

Everything else is unchanged, and the existing suite keeps passing.
