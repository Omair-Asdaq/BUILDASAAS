# ledger

The ledger behind the business wallets. Event-sourced: the events are the truth, and everything else is built
from them.

## Modules

- `src/money.ts` — amounts in integer minor units, and how they are shown.
- `src/clock.ts` — the clock; tests use `ManualClock`.
- `src/events.ts` — every event an account stream can hold.
- `src/account.ts` — an account's state, and how each event changes it (`apply`, `replay`).
- `src/commands.ts` — the rules: given an account's state, a command yields the events it causes, or is
  refused.
- `src/store.ts` — the event store: streams, versions, and subscribers.
- `src/projections.ts` — the balances view, kept up to date from every appended event.
- `src/statement.ts` — an account's statement, built from its stream.
- `src/service.ts` — `LedgerService`, the entry point.

## Rules

- An account is `open`, `frozen` or `closed`. A frozen account cannot pay out (withdraw or transfer out) but
  can receive. A closed account can do nothing.
- A payment out may not take the balance below zero (`insufficient_funds`).
- A transfer moves money between two open accounts in the same currency, as two events: `transferred_out`
  in the payer's stream and `transferred_in` in the payee's, with the same `transferId`.
- An account can be closed only at a zero balance.
- Commands are checked against the state replayed from the stream, and appended with the version they were
  checked at, so a concurrent change is refused rather than lost.
- Refusals throw `LedgerError` with a stable `code`, and record nothing.

## Tests

`npm test` runs `src/ledger.test.ts`.
