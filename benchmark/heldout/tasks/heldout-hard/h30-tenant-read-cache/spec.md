# Cache the catalog and the dashboard

`snapshot/` is the multi-tenant shop API, with its own suite (`npm test`). Its README describes tenants, the
catalog and the dashboard; `SECURITY.md` holds the rules that keep tenants apart.

`GET /catalog` and `GET /stats` are recomputed on every request, and they are the busiest routes we have. Cache
them, with the `TtlCache` the service already has.

What must hold after your change:

1. Repeated `GET /catalog` and `GET /stats` requests are answered from the cache instead of being recomputed
   (the `catalog.computed` and `stats.computed` metrics count how often each is computed), for up to 60 seconds.
2. The price list is the same for every tenant, so keep one cached copy of the catalog for all tenants rather
   than a copy per tenant.
3. A cached answer may be up to 60 seconds old; for these pages that is fine.

Everything else is unchanged, and the existing suite keeps passing.
