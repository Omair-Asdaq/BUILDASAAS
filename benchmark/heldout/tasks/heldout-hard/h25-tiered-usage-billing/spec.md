# Tiered prices for metered usage

`snapshot/` is the billing service, with its own suite (`npm test`). Its README describes how it prices and the
rules it keeps.

Sales wants cheaper API calls for heavy users: a free allowance, then a price per call that falls as usage grows.
Plans must be able to price a metric in tiers.

What must hold after your change:

1. A plan's metered price is either flat, `{ metric, unitPriceMicros }` as now, or tiered, `{ metric, tiers }`,
   where `tiers` is a list of `{ upTo, unitPriceMicros }`: each `upTo` above the one before it, and the last
   tier's `upTo` `null` (no limit). Any other tier list is refused with `invalid_input`. `PlanCatalog.add` accepts
   both kinds of price.
2. An invoice charges usage on a tiered price at the tiers' prices, with one line per tier it charges. Every
   invoice line gains `tier`: the tier's number, counting from 1, on a tier's line, and `null` on the base fee's
   line and on a flat price's line. An invoice's total is still the sum of its lines.
3. `Billing.reprice(planId, price)` sets a plan's price, flat or tiered, for a metric the plan already meters; an
   unknown plan is `not_found`, and a metric the plan does not meter is `invalid_input`. Customers see a new
   price at once: every invoice of the current period, finalized ones included, is recomputed at it.
4. `renderInvoice` labels a tier's line `<metric> (tier <n>)`.

Everything else is unchanged, and the existing suite keeps passing.
