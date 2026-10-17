# rooms

Meeting-room bookings: one-off or recurring, checked against opening hours and each other.

## Modules

- `src/time.ts` — times, written `2026-03-16T09:00` and read as UTC; spans and overlaps.
- `src/clock.ts` — the clock; tests use `ManualClock`.
- `src/recurrence.ts` — recurrence rules: validating, expanding to occurrence starts, describing, `RRULE`.
- `src/resources.ts` — rooms and their opening hours.
- `src/bookings.ts` — the booking store.
- `src/occurrences.ts` — a booking's occurrences, and every booking's occurrences in a window.
- `src/conflicts.ts` — which existing occurrences a new booking would overlap.
- `src/calendar.ts` — rendering an agenda, free slots, utilisation.
- `src/ics.ts` — a booking as an iCalendar file.
- `src/notifications.ts` — notices to booking owners.
- `src/service.ts` — `BookingService`, the entry point.

## Rules

- All times are UTC. A room has opening hours, `08:00` to `20:00` unless given.
- A booking lasts 15 minutes to 8 hours, starts after now, and every occurrence lies within one day's opening
  hours and overlaps no other occurrence on that room.
- A recurring booking is `daily` or `weekly` (optionally on chosen weekdays), every `interval` days or weeks,
  and ends after `count` occurrences or at `until`: exactly one of the two.
- Cancelling a booking cancels all of it; a cancelled booking keeps its id and is left out of every agenda.
- Owners are told when they book and when they cancel.
- Refusals throw `BookingError` with a stable `code`, and change nothing.

## Tests

`npm test` runs `src/rooms.test.ts`.
