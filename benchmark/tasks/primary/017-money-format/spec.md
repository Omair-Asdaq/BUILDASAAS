# Money formatting

The snapshot is a TypeScript package (`"type": "module"`). Create `src/money.ts` and export:

    export function formatMoney(minor: number, currency: 'USD' | 'EUR' | 'JPY'): string

`minor` is the amount in the currency's minor unit (cents for USD and EUR, yen for JPY). The rules:

1. `minor` must be an integer, and anything else throws a `RangeError` whose message names `minor`. An
   unknown currency throws a `RangeError` whose message names `currency`.
2. USD: two decimals, `$` before the number, `,` between thousands, `.` before the decimals:
   `123456` → `$1,234.56`.
3. EUR: two decimals, `.` between thousands, `,` before the decimals, and ` €` (a space, then the euro
   sign) after the number: `123456` → `1.234,56 €`.
4. JPY: no decimals, `¥` before the number, `,` between thousands: `1234567` → `¥1,234,567`.
5. A negative amount is written with a leading `-` before everything else: `-500` USD → `-$5.00`,
   `-500` EUR → `-5,00 €`.
