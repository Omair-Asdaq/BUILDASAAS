# ADR 0009 — Queue scheduling belongs to the workflow engine

Status: accepted.
Date: 2026-06-30.
Related: `docs/MEMORY.md` §8 (maintenance), ADR 0002 (BullMQ control plane).

## Context

Memory maintenance (Rule 12) must run periodically — dedupe, mark stale, prune telemetry. The
runner (`apps/worker/src/maintenance.ts`) needs a trigger, and the working system's trigger is a
repeatable job on the existing BullMQ queue.

The engine (`@buildasaas/workflow`) owned `start`, `signal` and `status`, but nothing could register a
repeating job. The question was whether to grow the engine's surface or let the caller construct its
own queue.

## Decision

**The engine owns scheduling.** `BullMqEngine.schedule(name, data, everyMs)` registers a repeatable
job on its queue:

- Repeatables are keyed by name and interval, so re-registering is idempotent and a restarted worker
  cannot accumulate duplicates.
- Completed jobs are removed; failures are retained up to a bound, so a failing maintenance pass is
  still inspectable.
- The connection is configured in exactly one place. The engine already owns the Redis connection,
  its queue name and its lifecycle (`close()`), so scheduling there reuses all of it.

`apps/worker` exposes `scheduleMaintenance(redisUrl, everyMs = DAILY_MS)`, which opens an engine,
registers `memory.maintain`, and closes it. The runner it triggers is lock-protected
(`withAdvisoryLock`), so even if a job is delivered twice, only one pass executes and the second
**skips** rather than failing.

## Consequences

- The engine's surface grows by one method; the alternative leaked queue transport into an app.
- The registration path itself is Redis-gated, so it is covered by the Redis integration suite
  rather than the offline one. The runner and the advisory lock are covered offline and in the
  DB-gated suite respectively.
- A deployment that prefers an external scheduler (cron, Kubernetes `CronJob`) can still call
  `runScheduledMaintenance` directly — the locking makes that safe alongside the queue.

## Alternatives rejected

- **The worker constructs its own `Queue`.** Duplicates connection handling and queue naming outside
  the package that owns them; an app would have to know BullMQ's API.
- **No scheduling: document a cron entry only.** Defers the concern outside the system, and leaves the
  builder with a maintenance function nothing calls — the exact gap this ADR closes.
- **A separate scheduler service.** More moving parts for one daily job; revisit only if scheduling
  grows beyond maintenance.
