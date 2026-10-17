# Abandoned carts keep stock locked forever

`snapshot/` is the inventory service of an online shop: the catalogue, stock levels, cart reservations,
orders, the event log and the stock reports. It has its own suite (`npm test`), and its README describes how
stock is counted.

A cart reserves stock as soon as an item is added. A shopper who leaves never releases it, so the shop shows
"out of stock" for items sitting in abandoned carts. Reservations must hold stock for a limited time only.

What must hold after your change:

1. `InventoryService` takes a `holdMs` option: how long a reservation holds its stock, 15 minutes when it is
   not given. A reservation's `expiresAt` is the time it was made plus `holdMs`. From that moment
   (`now >= expiresAt`) it has expired, and its `status` is `'expired'`.
2. An expired reservation holds nothing. Its quantities count as available again everywhere stock is
   counted: `available`, a new reservation, the stock summary, the low-stock report and the restock plan.
3. Placing an order from an expired reservation, or releasing one, is refused with an `InventoryError` coded
   `reservation_expired`. Nothing else changes: no stock moves and no order is made.
4. `extend(reservationId)` gives a held reservation a fresh hold, `expiresAt = now + holdMs`, and returns the
   reservation. Extending an expired one is refused as `reservation_expired`. Extending an ordered or
   released one is refused as `reservation_closed`, as releasing it already is. An unknown id is refused as
   it already is.
5. Each expiry is recorded in the event log once, as `{ type: 'expired', reservationId, at }`, where `at` is
   the reservation's `expiresAt`, not the moment the service noticed. Every call to the service first
   expires whatever is due. When several expire at once, their events are in order of `expiresAt`, then in
   the order the reservations were made, and all of them come before the event of the call that noticed
   them.
6. A reservation that is ordered or released before it expires never expires.

Everything else is unchanged, and the existing suite keeps passing.
