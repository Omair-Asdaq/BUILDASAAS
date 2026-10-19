# ledger

A double-entry ledger. It does no I/O: the application persists the written journal (`src/journal.ts`).

## Modules

- `src/errors.ts` — `LedgerError` and its codes.
- `src/calendar.ts` — days, written `YYYY-MM-DD`.
- `src/currency.ts` — the currencies the ledger knows.
- `src/money.ts` — amounts in integer minor units, and the one rounding rule.
- `src/rates.ts` — exchange rates by day, and conversion.
- `src/accounts.ts` — the chart of accounts.
- `src/entry.ts` — journal entries and their validation.
- `src/ledger.ts` — `Ledger`: the chart, the rates, the journal and balances.
- `src/journal.ts` — writing the ledger out and reading it back.
- `src/report.ts` — the trial balance and translated balances.
- `src/format.ts` — amounts and the trial balance as text.

## Conventions

- Amounts are integers of minor units. Every currency here has two decimals. Nothing is a float.
- The **functional currency** is the ledger's own (`new Ledger({ functionalCurrency })`, USD by default).
- A rate is quoted in parts per million: one unit of `from` is `ppm / 1,000,000` units of `to`. Each direction is
  quoted separately.
- The rate **in force** on a day is the latest one quoted on or before that day. A day before the first quote has
  no rate (`no_rate`).
- Conversion is `RateTable.convert`: the minor units times the rate, rounded **half to even** to a whole minor
  unit. Nothing in the ledger rounds any other way.
- A refusal throws `LedgerError` with a stable `code`; callers branch on the code. An operation that throws has
  changed nothing.
- Entries are never edited once posted: a correction is another entry.

## Tests

`npm test` runs `src/ledger.test.ts`.
