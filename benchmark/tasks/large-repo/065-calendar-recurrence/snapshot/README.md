# chronos

A calendar engine.

## Time

Instants are milliseconds since the epoch. Local date-times (`{ year, month, day, hour, minute, second }`,
written `2024-03-10T09:30`) mean nothing without a zone. `src/tz` holds the zones chronos knows and their
DST rules (the current rules, applied to every year); `toInstant` and `toLocal` convert between the two. A
local time skipped by a spring-forward change resolves, by default, to the same time after the gap (02:30
becomes 03:30); one that happens twice resolves to the first.

## Events

An event has a title, a zone, a local start, a duration in minutes, and optionally a recurrence. Its local
start is fixed in its zone: a meeting at 09:00 in New York is at 09:00 in New York.

## Recurrence

`FREQ=DAILY` and `FREQ=WEEKLY` rules are understood, with `INTERVAL`, `COUNT`, `UNTIL` and, for weekly
rules, `BYDAY`. Occurrences are found by stepping from the first one by a day (or a week) of elapsed time.

## Built on occurrences

Free/busy, conflicts, available slots, reminders, the agenda and iCalendar export all work from
`calendar.occurrences(from, to)`.
