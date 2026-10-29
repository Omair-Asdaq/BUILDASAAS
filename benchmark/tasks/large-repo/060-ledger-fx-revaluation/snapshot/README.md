# Group ledger

Double-entry bookkeeping for a group of legal entities.

## Amounts and currencies

- Every amount is an integer number of **minor units** of its currency (cents for USD and EUR, yen for JPY,
  fils for KWD). `src/currency.ts` lists the currencies the ledger knows and their minor-unit digits.
- Each entity has a **functional currency**. Every journal line carries its amount in the account's own
  currency and its value in the functional currency (`functional`).
- An exchange rate says how many units of the quote currency one unit of the base currency buys, written as
  a decimal string with at most 6 decimals (`'1.084500'`). The rate for a day is the one set for that day,
  or else the latest one before it. A rate is never used for a day before its own date.
- Every conversion rounds to the target currency's minor unit, **half to even** (`src/fx/convert.ts`).

## Accounts

Codes are four digits. Asset and expense accounts are debit-normal; liability, equity and income accounts
are credit-normal. An account is **monetary** when its balance is a fixed number of currency units (cash,
receivables, payables, loans); inventory, fixed assets and equity are not. Balances are reported signed
debit-positive: a credit balance is negative.

Account `3200` is retained earnings: the year-end close moves the year's income and expense into it.

## Periods

A period is a calendar month (`'2026-03'`). A period is open, closed or locked. Postings are accepted only in
open periods. Periods close in order: an earlier period must be closed before a later one, and a period can
be reopened only while the period after it is not closed. A locked period can never be reopened.

## Entries

An entry balances in the functional currency: its debit lines and its credit lines have the same functional
total. Posted entries are never changed: a mistake is corrected by `reverse()`, which posts the same lines
on the opposite sides and links the two entries.
