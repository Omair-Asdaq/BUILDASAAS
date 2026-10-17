# Customers can change plan in the middle of a billing period

`snapshot/` is the billing library behind a subscription product: plans, subscriptions, invoices, the
event log and the revenue report, with its own suite (`npm test`). Its README describes the conventions.

Today a customer who wants another plan has to cancel and subscribe again. That bills a whole new period
and forfeits the rest of the one they already paid for. Support asks for a plan change that is billed
fairly, whether it is an upgrade or a downgrade.

What must hold after your change:

1. `BillingService` gains `changePlan(subscriptionId, planId, day)`. It moves an active subscription to
   another plan on `day`, a day within its current period (on or after the period's start and before its
   end). The period does not move: the subscription keeps its start, its end and its renewal day.
2. It issues an invoice dated `day` to the subscription's customer, and returns it. The invoice has exactly
   two lines, in this order:
   - `Unused time on <old plan's name>`: minus the old plan's price × days left ÷ days in the period;
   - `Remaining time on <new plan's name>`: the new plan's price × days left ÷ days in the period.

   Days left count from `day` (included) to the period's end (excluded). Days in the period count from its
   start to its end. Each line's amount is rounded to a whole minor unit the way the library already
   rounds a scaled amount (half away from zero). The total is the sum of the two lines, so a downgrade's
   total is negative.
3. A negative total is credit owed to the customer, never paid out. `creditBalance(subscriptionId)` returns
   the subscription's credit as an amount in its currency (zero when there is none). Credit adds up across
   changes. An invoice with a positive total neither creates credit nor uses it.

   While there is credit, each invoice a renewal issues carries a second line, `Account credit`. Its amount
   is minus as much of the credit as the period's charge covers, so a renewal invoice's total never goes
   below zero. The rest of the credit stays for the renewals after.
4. Renewing after a change bills the new plan for the next period.
5. The change is recorded in the event log as `{ type: 'plan_changed', subscriptionId, from, to, on }`
   (the old and new plan ids and the day), before the `invoiced` event of its invoice.
6. A change is refused with a `BillingError`, and nothing changes: no invoice, no event, no credit, and the
   subscription stays as it was. The refusals:
   - the subscription is canceled (`subscription_canceled`);
   - the plan is the one it is already on (`same_plan`);
   - the plan is billed in another currency (`currency_mismatch`);
   - the plan is billed at another interval (`interval_mismatch`);
   - the day is outside the current period (`outside_period`).

   An unknown plan or subscription, and a malformed day, are refused as they already are elsewhere.
7. The revenue report counts the subscription under its new plan.

Everything else is unchanged, and the existing suite keeps passing.
