# The weekly meeting moves an hour twice a year

`snapshot/` is `chronos`, a calendar engine: its own time-zone database and conversions, events written in a
zone, calendars, free/busy, conflicts, availability, invitations, holidays, reminders, an agenda and
iCalendar import and export. It has its own suite (`npm test`), and its README describes recurrence.

Recurring events today repeat every 24 hours (or 7 days) of elapsed time, so after a DST change a 09:00
meeting happens at 08:00 or 10:00, and only `DAILY` and `WEEKLY` rules are understood. Recurrence must
follow the wall clock and the usual rule language.

What must hold after your change:

1. **Rules.** `parseRule(text)` reads a rule (`FREQ=MONTHLY;BYDAY=2TU;COUNT=6`) with `FREQ` (`DAILY`,
   `WEEKLY`, `MONTHLY`, `YEARLY`), `INTERVAL`, `COUNT` or `UNTIL` (not both; `UNTIL` as `YYYYMMDDTHHMMSSZ`),
   `BYMONTH` (1 to 12), `BYMONTHDAY` (1 to 31, or -1 to -31 counting from the month's end), `BYDAY` (`MO` to
   `SU`, with a signed ordinal such as `2TU` or `-1FR` for `MONTHLY` and `YEARLY` only), `BYSETPOS`
   (1 to 366 or -1 to -366) and `WKST`. Anything else, or a value out of range, is refused with a
   `CalendarError` coded `invalid_rule`. `formatRule(rule)` writes it back as
   `FREQ;INTERVAL;COUNT|UNTIL;BYMONTH;BYMONTHDAY;BYDAY;BYSETPOS;WKST`, leaving out `INTERVAL=1`, `WKST=MO` and
   what is not set, and keeping list values in the order given. Events take a rule as text or as a parsed
   rule, as their `recurrence`.
2. **The wall clock.** Every occurrence starts at the event's local start time, in the event's zone, on its
   day, whatever the DST changes in between. A local time that does not exist that day (a spring-forward gap)
   moves forward by the gap's length; one that happens twice (fall-back) is the first. Each occurrence lasts
   the event's duration in elapsed minutes.
3. **What a rule generates.** Starting from the event's start (which is always the first occurrence):
   `DAILY` every `INTERVAL` days; `WEEKLY` every `INTERVAL` weeks (weeks begin on `WKST`) on the `BYDAY` days,
   or the start's weekday; `MONTHLY` every `INTERVAL` months on the `BYMONTHDAY` days, or the `BYDAY` days of
   the month (an ordinal picks one: `2TU` is the second Tuesday, `-1FR` the last Friday; no ordinal means
   every such day), or the start's day of the month; `YEARLY` every `INTERVAL` years: with `BYMONTH`, in
   those months on days chosen as for `MONTHLY`; without it, `BYDAY` works within the whole year (`20MO` is the
   year's twentieth Monday, `MO` every Monday of the year), `BYMONTHDAY` means that day of every month, and
   with neither the start's month and day. With both `BYMONTHDAY` and `BYDAY`, a day must match both.
   `BYMONTH`, `BYMONTHDAY` and `BYDAY` (without ordinals) limit `DAILY`, and `BYMONTH` limits `WEEKLY`.
   `BYSETPOS` keeps only the n-th (or n-th from last) day of each period's set. A day that does not exist
   (the 31st of a 30-day month) is skipped, never moved.
4. **Ending.** `COUNT` counts occurrences from the start, before exclusions remove any. `UNTIL` is an instant;
   an occurrence starting at it is included. A rule with neither never ends, and every query of a window
   still returns.
5. **Exclusions and additions.** An event's `exdates` (local date-times in its zone) remove the occurrences
   that would have started then; its `rdates` add occurrences at those local times.
6. **Edited occurrences.** `calendar.editOccurrence(eventId, originalStart, changes)` changes one occurrence,
   named by the local date-time it would have started at: `{ start?, durationMinutes?, title?, cancelled? }`
   (a new `start` is a local date-time in the event's zone). Editing an occurrence the event does not have is
   refused with `not_found`.
7. **Queries.** `calendar.occurrences(from, to)` returns every occurrence (edits applied, cancelled ones left
   out) that overlaps `[from, to)`, as `{ eventId, title, start, end, originalStart, allDay, edited }`: `start`
   and `end` are instants, `originalStart` the local date-time (formatted `YYYY-MM-DDTHH:MM`) the occurrence
   had before any edit. They are sorted by `start`, then `eventId`. An occurrence moved into the window
   appears; one moved out of it does not.
8. **Everything built on occurrences.** Free/busy, conflicts, available slots, reminders and the agenda see
   exactly the occurrences of requirement 7.
9. **iCalendar.** Export writes the rule (`RRULE:` with `formatRule`), `EXDATE` and `RDATE` (with the
   event's `TZID`), and each edited occurrence as its own `VEVENT` with the same `UID` and a `RECURRENCE-ID`
   (a cancelled one with `STATUS:CANCELLED`). Importing that text gives a calendar with the same
   occurrences.

Everything else holds as before: single events, zones and conversions, and the rest of the suite.
