# Allocation takes whatever stock it meets first

`snapshot/` is `stockroom`, a warehouse management system kept in memory: SKUs with packs, warehouses and
locations, lots, a movement ledger, stock balances, orders and customers, reservations, picking, waves,
replenishment, cycle counts, put-away, shipping, returns, reports, a command API and CSV import. It has its
own suite (`npm test`), and its README describes the model.

Allocation (`allocateOrder`, `allocateAll`) is greedy: each line takes stock from the order's warehouse in
walk sequence, whatever its lot, and an order takes what it can. Replace it with an allocation engine.

What must hold after your change (quantities are in eaches; dates are `YYYY-MM-DD`):

1. **Eligible stock.** A line is allocated from balances of its SKU at pickable locations (kinds
   `pick-face`, `reserve`, `bulk`, not blocked), in lots that are not held, less what is already reserved on
   each balance. A lot with an expiry is eligible only when it expires at least the customer's minimum shelf
   life (`minShelfLifeDays`, 0 without a customer) after the order's `shipDate`; a lot expiring on or before
   the ship date never is.
2. **Rotation.** Lots with an expiry go first-expiry-first-out (earliest expiry, then earliest received,
   then lot code); lots without an expiry go first-in-first-out (earliest received, then lot code), after
   any lots with an expiry.
3. **Packs.** Within a lot, while the quantity still needed is at least one case (the SKU's `packs.case`),
   whole cases come first from case-pick locations (`pickUnit: 'case'`), as many as fit in what is needed
   and what the location has; then the rest comes from each-pick locations; then, if still short, from any
   eligible location of the lot (opening cases). Locations of one kind are taken in walk sequence.
4. **Batches.** `allocateAll(inventory, orders?)` (all open orders when none are given) allocates orders by
   `priority` (1 first), then `orderedAt`, then id, and returns their results in that order. Orders that
   are fully allocated, shipped or cancelled are skipped; a partially allocated order is allocated for what
   it still lacks.
5. **Ship complete.** An order with `shipComplete` that cannot be allocated in full reserves nothing and
   becomes `backordered`; its stock stays for the orders after it. Any other order reserves what it can:
   `allocated` when every line is covered, `partially-allocated` when some is, `backordered` when none is.
   A result's lines report `requested`, `allocated` (in total, earlier allocations included) and
   `backordered` (the rest).
6. **Warehouses.** With `allowSplit`, what the order's warehouse cannot cover is allocated from the other
   warehouses in priority order (lower `priority` first, then code), each by rules 1 to 3. Without it, only
   the order's warehouse is used.
7. **Shortages.** When an adjustment (or a cycle count, which adjusts) leaves a balance with less on hand
   than is reserved on it, reservations on that balance are released, lowest priority first (highest
   `priority` number, then latest `orderedAt`, then highest order id), each as far as needed, until the rest
   fits. The orders that lost stock have their status brought up to date, and `adjust` returns the released
   reservations (`released`, as they were before the release).
8. **Reallocation.** `reallocate(inventory, orderId)` releases an order's reservations and allocates it
   again by these rules.
9. **Available to promise.** `availableToPromise` counts only eligible stock as available, expired lots
   (expiry on or before its `date`) excluded, and the command API's `allocate` command (with `orders`,
   optional) runs `allocateAll`; `reallocate` (with `order`) runs `reallocate`.

Everything else holds as before: the existing suite passes.
