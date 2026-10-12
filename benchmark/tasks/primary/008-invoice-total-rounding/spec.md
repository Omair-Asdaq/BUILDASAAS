# Invoice totals

The snapshot is a TypeScript package (`"type": "module"`). Create `src/total.ts` and export one function:

    invoiceTotal(lines: readonly InvoiceLine[]): number

with

    export interface InvoiceLine {
      description: string;
      quantity: number;       // a positive integer
      unitPriceMinor: number; // a positive integer, in minor units (cents)
      taxPercent: number;     // 0..100, may be fractional
    }

The rules the acceptance suite checks, exactly:

1. A line's net is `quantity * unitPriceMinor`. A `quantity` that is not a positive integer, a
   `unitPriceMinor` that is not a positive integer, or a `taxPercent` outside 0..100 throws a
   `RangeError` whose message names the offending field.
2. The subtotal is the sum of the line nets.
3. When the subtotal is at least 100000 minor units, a volume discount of **10% of the subtotal**
   applies. The discount is rounded half-up to the nearest minor unit. The discounted subtotal is the
   subtotal minus that rounded discount. Below 100000 there is no discount.
4. Tax is computed per line, on the line's share of the discounted subtotal, rounded half-up to the
   nearest minor unit, and the line taxes are summed. When a discount applies, a line's share is
   `lineNet - round(discount * lineNet / subtotal)`; otherwise it is `lineNet`.
5. The total is the discounted subtotal plus the summed tax. Steps 3 and 4 are the only rounding
   steps; do not round again at the end.
6. An empty list has a total of 0.

`src/index.ts` may re-export the module. Keep the public surface to `src/total.ts` and the types in it.