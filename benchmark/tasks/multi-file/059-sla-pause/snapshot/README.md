# sla

Service-level targets for support tickets.

## Modules

- `src/clock.ts` — time, in UTC.
- `src/calendar.ts` — business calendars: working hours per weekday, and holidays.
- `src/business.ts` — counting and adding working minutes.
- `src/policies.ts` — the targets of each priority.
- `src/tickets.ts` — tickets and their statuses.
- `src/sla.ts` — where a ticket stands against its targets.
- `src/format.ts` — targets, times and minutes as text.
- `src/escalation.ts` — warnings and breaches, raised once.
- `src/breaches.ts` — breaches, and the breach report.
- `src/service.ts` — `SlaService`, the entry point.

## Rules

- Calendars give working hours per weekday, in UTC, less holidays. A policy runs on the calendar's working
  minutes, or around the clock (`urgent`, by default).
- Each ticket has two targets: the first response and the resolution (the ticket being solved). A target's
  clock starts when the ticket is opened. Its `deadline` is the moment its counted minutes reach the target's
  `minutes`.
- A target is `met` when achieved by its deadline, and `breached` when achieved later or not achieved by then.
  Until either, it is `active`, with `remainingMinutes` = `minutes` − `elapsedMinutes`.
- A breach is late by its `elapsedMinutes` less its `minutes`.
- Changing a ticket's priority re-evaluates its targets from when it was opened.
- Statuses move open → pending or solved, pending → open or solved, and solved → closed.
- Escalations: a warning once an active target has a quarter of its minutes or less left, and a breach once a
  target is breached without being achieved; each is raised once per ticket and target.
- At risk: active targets with a quarter of their minutes or less left, the soonest deadline first.
- Refusals throw `SlaError` with a stable `code`.

## Tests

`npm test` runs `src/sla.test.ts`.
