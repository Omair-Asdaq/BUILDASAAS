# Foreign-currency balances are never revalued

`snapshot/` is the ledger of a group of companies: legal entities with a functional currency, a chart of
accounts per entity, a journal of double-entry postings, accounting periods, exchange rates, balances, the
trial balance and financial statements, bank reconciliation, CSV import and an audit log. It has its own
suite (`npm test`), and its README describes how amounts, currencies and periods work.

An entity can hold accounts in a currency other than its functional currency, such as a USD bank account in a
EUR company. Every line on such an account carries two amounts: the amount in the account's currency, and
its value in the functional currency at the rate of the day it was posted. Nothing ever updates that value,
so at month end a USD balance is still carried at the rates of the days it moved, and the balance sheet is
wrong. Closing a period must revalue those balances.

What must hold after your change:

1. **What is revalued.** When a period is closed, every account of the entity that is *monetary* and whose
   currency is not the entity's functional currency is revalued, if its balance as of the period's last day
   is not zero in its own currency. Non-monetary accounts and accounts in the functional currency are never
   revalued.
2. **The closing rate.** An account is revalued at the rate from its currency to the functional currency on
   the period's last day, or, when there is none for that day, the latest rate before it. A rate dated after
   the last day is never used.
3. **The difference.** For each revalued account, the difference is its balance in its own currency
   converted at the closing rate (rounded to the functional currency's minor unit, half to even, as every
   conversion in the ledger is), minus its balance in the functional currency as of the last day. Balances
   are signed debit-positive, as `balance()` returns them.
4. **The revaluation entry.** All the differences of a close are posted as **one** entry, dated the period's
   last day, with `kind: 'revaluation'`: for each account with a non-zero difference, a line on that account
   whose amount in the account's currency is zero and whose functional amount is the difference (a debit
   when the difference is positive, a credit when it is negative), and one line on the FX account for the
   opposite of their total. The entry balances in the functional currency. When every difference is zero, no
   entry is posted.
5. **The FX account.** `LedgerService` takes an `fxAccount` option: the code of the entity's account for
   unrealised exchange gains and losses, `'7900'` when it is not given. When a close needs a revaluation
   entry and the entity has no account with that code, the close is refused with a `LedgerError` coded
   `unknown_account`.
6. **The reversal.** A revaluation is undone on the first day of the next period by an entry with
   `kind: 'revaluation-reversal'` that has the same lines on the opposite sides. If the next period is open
   when the period is closed, the reversal is posted at once; otherwise it is posted when that period is
   opened. After the reversal, every revalued account is back to its functional balance before the
   revaluation, so the next close revalues from there.
7. **Refusals change nothing.** If a rate needed for the close is missing, the close is refused with
   `missing_rate`; if the FX account is missing, with `unknown_account`. Either way nothing is posted, the
   period stays open, and no audit event is recorded for the close.
8. **Year end.** At a year-end close (a December period), the revaluation is posted **before** the closing
   entry, so the year's unrealised gain or loss is closed into retained earnings with every other income
   and expense.
9. **Reopening.** Reopening a closed period that was revalued undoes its revaluation: the revaluation entry
   is reversed (as `reverse()` does, dated the period's last day) and, if its revaluation reversal was
   already posted, that entry is reversed too, dated the first day of the next period. A reversal that was
   still waiting for the next period to open is dropped. Closing the period again revalues afresh, at the
   rates known then.
10. **Audit.** A close that posts a revaluation records an audit event `period.revalued` for the entity,
    with `detail` holding `period`, `accounts` (how many accounts were revalued) and `net` (the FX line's
    functional amount, signed debit-positive), before the `period.closed` event.

Every existing rule still holds: entries balance in the functional currency, closed and locked periods
refuse postings, reports and the trial balance include every account, and the existing suite passes.
