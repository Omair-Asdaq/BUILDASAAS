# jobs

The background job queue: producers enqueue jobs, workers lease them and report back.

## Modules

- `src/clock.ts` — the clock (`ManualClock` in tests), and durations as text.
- `src/backoff.ts` — how long to wait before retrying.
- `src/jobs.ts` — jobs and the job store.
- `src/scheduling.ts` — which job a worker gets next.
- `src/leases.ts` — what happens when a lease runs out.
- `src/events.ts` — the event log, with subscribers.
- `src/metrics.ts` — counts and waits.
- `src/queue.ts` — `JobQueue`, the entry point.
- `src/runner.ts` — `Runner`: handlers per job type.
- `src/scheduler.ts` — `Scheduler`: jobs enqueued on a fixed interval.

## Rules

- A job type looks like `email.send`. Options: `priority` (whole, -100 to 100, default 0), `delayMs` (whole,
  at least 0), `maxAttempts` (whole, 1 to 25, default 5), `idempotencyKey` (enqueueing again with the same key
  returns the job that has it).
- `claim` gives a worker the available job with the highest priority, then the one available longest, then
  the one enqueued first. The job is leased to that worker for `leaseMs` (default 5 minutes), and its attempt
  count goes up by one. `heartbeat` extends a lease.
- Only the worker holding a job's lease may `complete` or `fail` it (`not_leased` otherwise).
- `fail` with attempts left puts the job back after the backoff: the base (default 10s) doubled for each
  attempt made after the first, at most the cap (default 1h). On the last attempt the job fails for good.
- A lease that runs out puts the job back at once, or fails it for good on its last attempt, with
  `lastError` `lease expired`. Leases are checked whenever a worker claims, completes or fails, on `stats()`,
  and on `reap()`.
- Every change is an event: `enqueued`, `claimed`, `completed`, `retried`, `failed`, `lease_expired`.
- Refusals throw `QueueError` with a stable `code`, and change nothing.

## Tests

`npm test` runs `src/jobs.test.ts`.
