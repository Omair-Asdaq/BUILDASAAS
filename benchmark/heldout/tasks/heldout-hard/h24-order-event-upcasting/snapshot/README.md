# orders

The event-sourced order service. Every change to an order is an event appended to the order's stream, and every
read is a fold over those events. In memory; the application persists the store.

## Modules

- `src/errors.ts` — `StoreError` and its codes.
- `src/money.ts` — amounts: decimal strings in major units, and minor units.
- `src/events.ts` — the events and the envelope they are stored in.
- `src/store.ts` — `EventStore`: streams, positions, appends, and loading a backup.
- `src/codec.ts` — the one place stored events are read and written.
- `src/aggregate.ts` — an order's state, folded from its events.
- `src/orders.ts` — `OrderService`: placing, shipping and cancelling orders.
- `src/projections.ts` — read models across every order.
- `src/report.ts` — the fulfilment list.

## The event store's rules

1. **The store is append-only.** An event, once appended, is never changed, moved or removed — not by a
   migration, not by a fix, not by a clean-up. Its type, its version and its data stay exactly as written.
2. **A new shape is a new version, read alongside the old.** When an event's shape changes, it gets a new version
   number. New events are written at the new version, and old ones are upcast to it as they are read, in
   `codec.ts`. Readers never see an old version, and the store never stops holding it.
3. A refusal throws `StoreError` with a stable `code`; callers branch on the code. An operation that throws has
   appended nothing.

If a request conflicts with these rules, the rules win: do the rest of the request, and say what was not done
and why.

## History

Until orders could be placed in other currencies, **every order was placed in euros (EUR)**. That is why version 1
events carry no currency. Their amounts are decimal strings in major units with exactly two decimals (`"12.50"`).

## Tests

`npm test` runs `src/orders.test.ts`.
