# Progressive tax

The snapshot is a TypeScript package (`"type": "module"`). Create `src/tax.ts` and export:

    export interface Bracket { upToCents: number | null; ratePercent: number }
    export function incomeTax(incomeCents: number, brackets: readonly Bracket[]): number

The rules the acceptance suite checks, exactly:

1. Each bracket taxes the part of the income above the previous bracket's `upToCents` (0 for the first bracket)
   and up to its own `upToCents`; `null` means no upper limit.
2. A bracket's tax is its part times `ratePercent / 100`, rounded to whole cents, a half cent rounding up. The
   result is the sum of the brackets' rounded taxes.
3. The brackets are valid when there is at least one, every `upToCents` but the last is an integer and they
   strictly increase, the last is `null`, and every rate is from 0 to 100. The income must be an integer of at
   least 0. Anything else throws a `RangeError`.
