# Splitting an invoice loses a cent

`snapshot/` is a small invoice-splitting library: `src/allocate.ts` splits an amount by weights,
`src/split.ts` splits an invoice between payers with it, `src/split.test.ts` is the existing suite, and
`README.md` documents the API.

The report:

> Splitting a $100.00 invoice three ways bills $33.33 three times, so we collect $99.99. Splitting 5
> cents six ways bills 1 cent six times — 6 cents for a 5-cent invoice.

What must hold after your change:

1. The shares always add up to exactly `totalMinor`.
2. Each share starts as `floor(totalMinor * weight / sum)` (`sum` is the sum of the weights). The cents
   left over are then handed out one at a time, to the shares with the largest remainder
   `(totalMinor * weight) mod sum`; between equal remainders, the earlier position goes first. No share
   gets more than one extra cent.
3. A zero weight always gets 0.
4. Validation is unchanged: `totalMinor` must be a non-negative integer, `weights` a non-empty list of
   non-negative integers that are not all zero, and each `RangeError` names the field.
5. `splitInvoice` follows these rules and keeps the payers' order. Keep the public API (`allocate`,
   `Payer`, `Share`, `splitInvoice`), and the existing suite keeps passing.

The hidden acceptance suite is applied after your change. A fix that special-cases its inputs will not
pass it. State which line you changed and why.
