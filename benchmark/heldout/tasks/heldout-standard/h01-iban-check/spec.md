# IBAN validation

The snapshot is a TypeScript package (`"type": "module"`). Create `src/iban.ts` and export:

    export function normalizeIban(input: string): string
    export function isValidIban(input: string): boolean

The rules the acceptance suite checks, exactly:

1. `normalizeIban` removes every space character (U+0020) and upper-cases the letters. It changes nothing else.
2. After normalising, an IBAN is valid when all of these hold:
   - it is two letters (the country), two digits (the check digits), then 1–30 letters or digits;
   - the country is in the table below and the IBAN's length is the table's length for it;
   - the mod-97 check passes: move the first four characters to the end, replace every letter by two digits
     (`A` = 10, `B` = 11, … `Z` = 35), and read the result as a decimal number; its remainder modulo 97 is 1.
3. Any other character makes the IBAN invalid. `isValidIban` returns `false` for anything invalid and never
   throws.

| Country | Length |
|---|---|
| BE | 16 |
| CH | 21 |
| DE | 22 |
| ES | 24 |
| FR | 27 |
| GB | 22 |
| IT | 27 |
| NL | 18 |
| NO | 15 |
| PK | 24 |
