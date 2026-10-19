# addBusinessDays: holidays, going backwards, and weekend starts

`snapshot/` has `src/business-days.ts` with

    addBusinessDays(date: string, days: number, holidays?: readonly string[]): string

on `YYYY-MM-DD` dates in the UTC calendar, and a suite (`npm test`) that passes. Users report three problems:
holidays are ignored; a negative `days` returns the start date instead of counting backwards; and starting on a
Saturday with `days = 1` gives Tuesday instead of Monday.

What must hold after your change:

1. A business day is a Monday to Friday that is not one of `holidays`.
2. For `days > 0`, step forward one calendar day at a time; every business day reached counts one, and the
   result is the date at which the count reaches `days`. For `days < 0`, the same stepping backwards.
   For `days = 0`, the result is the start date itself, whatever day it is.
3. The start date never counts, whether or not it is a business day.
4. A date that is not a valid `YYYY-MM-DD`, or a `days` that is not an integer, throws a `RangeError`, as it
   does today.

The existing suite keeps passing.
