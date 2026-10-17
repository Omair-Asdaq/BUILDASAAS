# billing

The billing library behind the subscription product. It holds no I/O: the service keeps its state in an
in-memory store, and the application around it persists the store and the event log.

## Modules

- `src/money.ts` — amounts in integer minor units (cents) of one currency, and the arithmetic on them.
- `src/calendar.ts` — days (`YYYY-MM-DD`, UTC) and billing periods.
- `src/plans.ts` — the plan catalogue.
- `src/subscription.ts` — a subscription and the transitions it can make.
- `src/invoice.ts` — invoices, their lines, and how they are rendered.
- `src/events.ts` — the event log every change is recorded in.
- `src/store.ts` — the in-memory store of subscriptions and invoices.
- `src/report.ts` — monthly recurring revenue.
- `src/service.ts` — `BillingService`, the one entry point that changes anything.

## Conventions

- Amounts are integers of minor units; every currency has two decimals. Nothing here is a float, and a
  scaled amount is rounded half away from zero (`scale`).
- A period runs from its start (included) to its end (excluded). A subscription renews on the day of the
  month it started on; a shorter month ends on its last day.
- A refusal throws `BillingError` with a stable `code`. Callers branch on the code, never on the message.
  An operation that throws has changed nothing.
- Every change the service makes is recorded in the event log, and every invoice it issues is recorded as
  an `invoiced` event.

## Tests

`npm test` runs the suite in `src/billing.test.ts`.
