# `REQUEST_TIMEOUT=1h30m` gives a one-hour timeout

`snapshot/` is a service's configuration library: `src/duration.ts` parses and formats durations,
`src/config.ts` reads the timeouts with it, `src/duration.test.ts` is the existing suite, and
`README.md` documents the format.

The report:

> We set `REQUEST_TIMEOUT=1h30m` and requests time out after an hour. A typo, `IDLE_TIMEOUT=10mins`, was
> accepted silently as ten minutes instead of being refused at start-up.

What must hold for `parseDuration(text)` after your change:

1. Whitespace at either end is ignored.
2. The text is one or more groups. A group is one or more ASCII digits immediately followed by a unit:
   `d`, `h`, `m`, `s` or `ms`. Groups may be separated by whitespace (`1d 2h`).
3. Units appear from the largest to the smallest — `d`, `h`, `m`, `s`, `ms` — and each at most once.
4. The result is the sum of the groups, in milliseconds: `1h30m` is 5,400,000; `1m30s500ms` is 90,500.
5. Anything else throws a `RangeError` whose message contains the original text: an empty text, an
   unknown unit (`10mins`, `5x`), a sign, a decimal point, a space between the digits and the unit,
   digits with no unit, a unit out of order or repeated.
6. `formatDuration` and `loadConfig` are unchanged, and `parseDuration(formatDuration(n))` is `n`. Keep
   the public API, and the existing suite keeps passing.

The hidden acceptance suite is applied after your change. A fix that special-cases its inputs will not
pass it. State which line you changed and why.
