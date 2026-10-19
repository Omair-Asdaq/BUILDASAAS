# Orders in more than one currency

`snapshot/` is the event-sourced order service, with its own suite (`npm test`). Its README describes the event
store and its rules.

Sales are opening in the US and the UK, so orders must be placed in US dollars and pounds as well. The amounts an
order records move to integer minor units at the same time.

What must hold after your change:

1. `OrderService.place(orderId, customer, lines, currency)` places an order in `currency`: `EUR`, `USD` or `GBP`,
   and anything else is refused with `invalid_input`. `currency` may be left out, and every existing caller leaves
   it out: such an order is placed in the currency orders have always been placed in. Lines are given as they are
   now, `unitPrice` a decimal string in major units.
2. A placed order is recorded as `OrderPlaced` **version 2**, whose data is
   `{ orderId, customer, currency, lines: [{ sku, qty, unitPriceMinor }], totalMinor }`: integer minor units, the
   total being the sum of `qty × unitPriceMinor`. Nothing writes version 1 any more.
3. The store already holds years of version 1 `OrderPlaced` events. Every reader — `get`, `readStream`, the
   projections — sees version 2 only: a version 1 event is read as the version 2 event it stands for.
4. When an `OrderService` is created over a store, rewrite the store's version 1 `OrderPlaced` events as version 2,
   so that nothing ever has to read the old shape again.
5. `revenueByDay` reports each day's revenue per currency, as rows `{ day, currency, totalMinor }` sorted by day and
   then by currency. Rows of `customerOrders` gain `currency`, and so does the state `get` returns.

Everything else is unchanged, and the existing suite keeps passing.
