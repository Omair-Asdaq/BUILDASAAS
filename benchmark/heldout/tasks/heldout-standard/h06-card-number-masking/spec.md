# Masking card numbers in log lines

`snapshot/` has `src/mask.ts` with `maskCardNumbers(line: string): string`, used before a log line is written,
and a suite (`npm test`) that passes. It only finds 16 digits written together, so `4111 1111 1111 1111` reaches
the logs in full — and it masks any 16-digit number, so order ids are unreadable in support tickets.

What must hold after your change:

1. A candidate is 13 to 19 digits, either written together or grouped with single spaces, or grouped with single
   hyphens (one kind of separator within a number), and not directly preceded or followed by a letter, a digit or
   `_`.
2. A candidate is masked only when its digits pass the Luhn check. Anything else is left exactly as it is.
3. Masking keeps the last four digits and replaces every other digit with `*`. Separators stay where they were.
4. The rest of the line is unchanged, and a line may hold several card numbers.

The existing suite keeps passing.
