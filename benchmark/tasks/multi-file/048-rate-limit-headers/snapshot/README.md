# gateway

The request pipeline of the API gateway. `Gateway.handle(request)` takes a request and returns a response;
the HTTP server around it only translates.

## Modules

- `src/http.ts` — the request and response shapes, and header helpers.
- `src/clock.ts` — the clock; tests use `ManualClock`.
- `src/accounts.ts` — accounts, their tier, and suspension.
- `src/tiers.ts` — what each tier allows.
- `src/keys.ts` — API keys.
- `src/auth.ts` — who a request is from.
- `src/router.ts` — the route table and path patterns.
- `src/routes.ts` — the routes the gateway serves.
- `src/limiter.ts` — the per-minute rate limit.
- `src/cache.ts` — the response cache.
- `src/metrics.ts` and `src/logger.ts` — what operations sees.
- `src/gateway.ts` — `Gateway`, which runs the pipeline.

## How a request is handled

1. **Authentication.** `Authorization: Bearer <key>`. No key, an unknown one or a revoked one is `401`
   with `WWW-Authenticate: Bearer`.
2. **Account.** A suspended account is `403`.
3. **Routing.** An unknown method and path is `404`. It takes nothing from the limit.
4. **Cache.** A `GET` on a cacheable route is answered from the cache while the entry is fresh
   (`X-Cache: hit`). A cache hit takes nothing from the limit.
5. **Rate limit.** Each account has a limit in requests per minute, from its tier. Windows are calendar
   minutes of the gateway's clock: a window starts at a whole minute (`now - now % 60000`) and lasts 60
   seconds. A request takes its route's `cost` (1 unless the route says otherwise). A request that would
   take the account past its limit is refused with `429` and takes nothing.
6. **Handler.** The route's handler answers; a `200` to a cacheable `GET` is cached (`X-Cache: miss`).

## Conventions

- Header names are stored lowercase; read them with `header(response, name)`, which ignores case. Header
  values are strings.
- Configuration mistakes throw `GatewayError` with a stable `code`.

## Tests

`npm test` runs `src/gateway.test.ts`.
