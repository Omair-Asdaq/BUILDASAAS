# audit-log

Who did what, when, to what: the audit log of our platform.

## Modules

- `src/events.ts` — what a record holds, and what the log refuses to store.
- `src/store.ts` — records by id, in the order they were written.
- `src/query.ts` — filters, and pages by id.
- `src/retention.ts` — how long each category is kept.
- `src/sweep.ts` — deleting what is no longer kept.
- `src/redact.ts` — personal details, and forgetting a person.
- `src/export.ts` — CSV and JSON lines.
- `src/digest.ts` — a day's records in a few lines.
- `src/suspicious.ts` — bursts of failed logins.
- `src/log.ts` — `AuditLog`, the entry point.

## Rules

- Records are never edited, except that forgetting a person redacts their details. Ids are `rec_000001`
  upwards, so they sort in the order written.
- Retention is per category: `auth` 90 days, `billing` for good, `admin` 365 days and `data_access` 30 days by
  default. A record is expired once it is as old as its category's retention; a sweep deletes every expired
  record.
- Forgetting a person redacts every detail of every record they did (actor) or that was done to them
  (subject). The records stay.
- Exports redact personal details (`email`, `ip`, `phone`, `name`) always.
- Changes the log makes to itself (retention, forgetting) are recorded under the tenant `platform`, in the
  `admin` category.
- Refusals throw `AuditError` with a stable `code`.

## Tests

`npm test` runs `src/audit.test.ts`.
