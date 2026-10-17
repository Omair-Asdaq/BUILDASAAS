# Business accounts need an overdraft

`snapshot/` is the ledger behind our business wallets. It is event-sourced: every change is an event in the
account's stream, an account's state is its events replayed, and the balances view and the statement are built
from the same events. It has its own suite (`npm test`), and its README describes the rules.

Business customers ask for an overdraft facility: a limit below zero they may spend down to.

What must hold after your change:

1. `LedgerService` gains `setOverdraft(accountId, limit)`. The limit is in minor units. It lets the
   account's balance go below zero, down to minus the limit. `0` removes the facility.

   Setting a limit is recorded in the account's stream as an event
   `{ type: 'overdraft_set', accountId, at, limit }`.
2. A withdrawal or a transfer out is allowed when the balance after it is at least minus the account's
   limit. Otherwise it is refused as `insufficient_funds`, as it is today. Every other rule stays: a frozen
   or closed account still cannot pay out.
3. `available(accountId)` returns the balance plus the limit.
4. Setting a limit is refused with a `LedgerError` and records nothing when:
   - the limit is not a whole number of at least 0 (`invalid_amount`);
   - the limit is smaller than the amount the account is already overdrawn by (`limit_below_balance`);
   - the account is closed (`account_closed`).

   A frozen account may have its limit changed.
5. `state(accountId)` reports the limit as `overdraftLimit` (0 when none was set). Like everything in the
   state, it comes from replaying the account's events.
6. Each statement line gains `overdrawn`: `true` when the balance after that line is below zero. In the
   rendered statement such a line ends with two spaces and `OD`. Setting a limit does not appear on the
   statement.
7. `overdrawnAccounts()` returns every account whose balance is below zero, as
   `{ accountId, balance, limit }`, sorted by account id. It comes from the balances view, so it is the same
   after `rebuild()`.
8. An account can still be closed only at a zero balance.

Everything else is unchanged, and the existing suite keeps passing.
