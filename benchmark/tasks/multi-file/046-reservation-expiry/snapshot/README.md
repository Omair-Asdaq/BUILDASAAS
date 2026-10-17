# inventory

The inventory service of the shop: what is in the warehouse, what carts are holding, and what has been sold.

## Modules

- `src/clock.ts` — the clock every timestamp comes from; tests use `ManualClock`.
- `src/catalog.ts` — products, their SKUs and reorder levels.
- `src/stock.ts` — stock levels per SKU.
- `src/reservations.ts` — reservations: the stock a cart holds.
- `src/orders.ts` — orders placed from reservations.
- `src/events.ts` — the event log.
- `src/report.ts` — the stock summary and the low-stock report.
- `src/service.ts` — `InventoryService`, the entry point.

## How stock is counted

- `onHand` is what the warehouse holds. `reserved` is what open reservations hold. `available` is
  `onHand - reserved`, and is never negative.
- A reservation takes all of its lines or none of them: if any line is short, nothing is reserved.
- Placing an order ships the reservation's lines: `onHand` and `reserved` both go down by each quantity.
- Releasing a reservation gives its quantities back to `available`.
- A product is low on stock when its `available` is at or below its reorder level.
- Times are milliseconds from the service's clock. Every change is recorded in the event log with the time
  it happened.
- Refusals throw `InventoryError` with a stable `code`, and change nothing.

## Tests

`npm test` runs `src/inventory.test.ts`.
