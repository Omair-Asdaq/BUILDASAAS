# Plan change proration

The snapshot is a TypeScript package (`"type": "module"`). Create `src/proration.ts` and export:

    export interface PlanChange {
      oldPriceMinor: number; // the price of the current plan for one full period, in cents
      newPriceMinor: number; // the price of the new plan for one full period, in cents
      periodDays: number;    // the length of the billing period in days
      daysUsed: number;      // the days of the period already used on the old plan
    }

    export function prorationCharge(change: PlanChange): number

The rules:

1. Every field must be an integer. Prices must be at least 0, `periodDays` at least 1, and `daysUsed`
   between 0 and `periodDays` inclusive. Anything else throws a `RangeError` whose message names the
   offending field.
2. `remaining = periodDays - daysUsed`.
3. `credit = round(oldPriceMinor * remaining / periodDays)` and `charge = round(newPriceMinor * remaining /
   periodDays)`, each rounded half-up to a whole cent.
4. The result is `charge - credit`: positive is an amount to charge now, negative is a credit (a
   downgrade). Steps 3's two roundings are the only rounding.
