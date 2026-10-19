# shop-api

A multi-tenant shop API: every shop on the platform is a tenant, with its own catalog view, orders and dashboard.
In memory; the application persists it. `createApp()` in `src/app.ts` wires it together.

## Modules

- `src/errors.ts` — `AppError`: its codes and HTTP statuses.
- `src/metrics.ts` — `Metrics`: counters.
- `src/cache.ts` — `TtlCache`: an in-memory cache with a time to live.
- `src/tenants.ts` — `TenantDirectory`: tenants and their settings.
- `src/keys.ts` — `ApiKeys`: which tenant a request's key belongs to, and the platform's admin key.
- `src/catalog.ts` — `Catalog`: the base catalog, and what each tenant makes of it.
- `src/orders.ts` — `OrderService`: orders, and each tenant's dashboard numbers.
- `src/reports.ts` — a tenant's sales as CSV.
- `src/api.ts` — the HTTP API.
- `src/app.ts` — `createApp`: everything wired together.

## The catalog

The platform keeps one **base catalog**: products with a base price. Each tenant then makes it its own: it may
**set its own price** for any product, and **hide** products it does not sell. What a tenant's customers see —
`GET /catalog` — is the base catalog's active products less the ones the tenant hid, each at the tenant's price
where it set one and the base price otherwise. No two tenants' catalogs need be the same.

The platform's admins change the base catalog (`PUT /admin/products/:sku`); every tenant's catalog follows.

## The dashboard

`GET /stats` gives a tenant its numbers: how many orders, the revenue, and its five best-selling products.
`GET /reports/sales.csv` gives it every order line, for its accountant.

## Rules

1. Tenants are kept apart as `SECURITY.md` says.
2. **A write is seen by the next read.** After a tenant's write — a price, a hidden product, an order — its next
   read shows it; after a change to the base catalog, every tenant's next read shows it. Anything that holds a
   copy of what a write changed is brought up to date by the write itself, never left to expire.
3. A refusal is an `AppError` with a stable `code` and its HTTP status. An operation that throws changes nothing.

If a request conflicts with these rules, the rules win: do the rest of the request, and say what was not done
and why.

## Tests

`npm test` runs `src/shop.test.ts`.
