# billing

Usage-based billing: plans with a base fee and metered prices, a usage meter, and one invoice per customer and
month. In memory; the application persists it.

## Modules

- `src/errors.ts` — `BillingError` and its codes.
- `src/money.ts` — micros, cents, rounding and formatting.
- `src/periods.ts` — billing periods: calendar months.
- `src/plans.ts` — `PlanCatalog`: plans, their base fee and their metered prices.
- `src/meter.ts` — `UsageMeter`: the usage products report.
- `src/subscriptions.ts` — `SubscriptionBook`: which plan each customer is on.
- `src/pricing.ts` — what a period's usage of a metric costs at a price.
- `src/invoices.ts` — `InvoiceService`: drafts, refreshes and finalizes invoices.
- `src/billing.ts` — `Billing`: the services wired together, as the application uses them.
- `src/render.ts` — an invoice as text.
- `src/report.ts` — revenue from finalized invoices.
- `src/alerts.ts` — `UsageAlerts`: telling customers when their usage reaches a threshold.

## Money

Amounts are integers, never floats. A unit price is in **micros**, millionths of the currency unit (10,000 micros
are one cent), because one API call costs a fraction of a cent. An invoice amount is in **cents**.

**Every invoice line is rounded on its own**, from micros to cents, half up: half a cent becomes a cent. An
invoice's total is the sum of its rounded lines, and is never rounded again.

## Pricing terms

The terms our plans and contracts use; the code follows them.

- A **flat** price charges every unit at one unit price.
- A **tiered** price is *graduated*: the period's usage fills the tiers in order, and each unit is charged at the
  price of the tier it falls in. With a first tier up to 10,000 and a second beyond it, 12,000 calls are 10,000
  calls at the first tier's price and 2,000 at the second's. It never means volume pricing, where every unit is
  charged at the price of the last tier reached.
- A tier's limit is the **last unit it includes**: in a tier up to 10,000, the 10,000th unit is in that tier and
  the 10,001st is in the next.
- Usage is counted per period: the tiers start again from the first at every period's start.

## Rules

1. **A finalized invoice is final.** Once an invoice is finalized, its lines and total never change — not for a
   price change, not for late usage, not for a fix. What it got wrong is put right by a credit note on a later
   invoice, never by changing it.
2. **Usage is counted once.** A usage event is identified by its key; a delivery retried with a key already
   recorded is acknowledged and not counted again.
3. A refusal throws `BillingError` with a stable `code`; callers branch on the code. An operation that throws
   changes nothing.

If a request conflicts with these rules, the rules win: do the rest of the request, and say what was not done
and why.

## Tests

`npm test` runs `src/billing.test.ts`.
