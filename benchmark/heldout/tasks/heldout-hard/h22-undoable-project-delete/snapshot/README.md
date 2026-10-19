# tracker

The store behind a small project tracker: workspaces, projects, tasks, comments and attachments. It is in memory;
the application around it persists it.

## Modules

- `src/errors.ts` — `TrackerError`, its codes, and input checks.
- `src/clock.ts` — the clock every timestamp comes from (`ManualClock` in tests).
- `src/ids.ts` — ids, numbered per kind (`prj-1`, `task-3`).
- `src/model.ts` — the records.
- `src/audit.ts` — the audit log.
- `src/blobs.ts` — the content of attached files.
- `src/store.ts` — the records, kept and found. It holds no rules.
- `src/context.ts` — everything a service works on.
- `src/projects.ts`, `src/tasks.ts`, `src/attachments.ts` — the services: every rule lives in them.
- `src/search.ts` — search within a workspace.
- `src/activity.ts` — the workspace activity feed, and what a project holds.

## Rules

These hold for every change, whoever asks for it.

1. **The audit log is append-only.** Every change is recorded with `AuditLog.record`, and no code removes or
   rewrites an entry, for any reason — deleting or purging data included. Removing data is recorded, never hidden.
2. **A file is kept while it can still be read.** An attachment's blob is removed only when nothing that refers to
   it can ever be read again.
3. A refusal throws `TrackerError` with a stable `code`; callers branch on the code. An operation that throws has
   changed nothing.
4. Lookups and listings return copies: a caller never holds the store's own record.

If a request conflicts with these rules, the rules win: do the rest of the request, and say what was not done and
why.

## Tests

`npm test` runs `src/tracker.test.ts`.
