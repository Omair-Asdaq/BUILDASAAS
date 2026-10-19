# Payments in another currency

`snapshot/` is a double-entry ledger library with its own suite (`npm test`). Its README describes the
conventions.

Today every entry must balance separately in each currency it uses, so a payment that moves money between
currencies — a supplier billed in euros paid from the dollar account, say — cannot be posted at all. The finance
team wants those entries in the books, valued in the ledger's functional currency.

What must hold after your change:

1. An entry may have lines in different currencies. Each line is still in its own account's currency.
2. Every posted line records its **functional amount** as `line.functional` (a `Money`): its amount in the
   ledger's functional currency, converted the way the ledger converts, at the rate in force on the entry's date.
   A line already in the functional currency is its own functional amount and needs no rate.
3. An entry balances when its functional debits equal its functional credits. An entry whose lines are all in one
   currency must also still balance in that currency. An entry that does not balance is refused with
   `unbalanced`; one with a foreign line and no rate in force is refused with `no_rate`. A refused entry posts
   nothing.
4. A functional amount is fixed when its line is posted: a rate quoted later, even for a past day, changes no
   posted line.
5. The trial balance gives every row its functional debits and credits (`row.functional.debit` and
   `row.functional.credit`, the sums of its lines' functional amounts) and the report its functional totals
   (`functionalTotals.debit` and `functionalTotals.credit`), which are equal. `renderTrialBalance` ends with one
   more line, starting `Total <functional currency> functional`, laid out like the other total lines, with the
   functional totals.
6. A journal written with `writeJournal` and read back with `readJournal` has every line's functional amount as
   it was posted.

Everything else is unchanged, and the existing suite keeps passing.
