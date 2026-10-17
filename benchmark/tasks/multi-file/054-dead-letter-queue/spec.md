# Dead letters: keep the jobs that failed for good, and let us run them again

`snapshot/` is our background job queue: jobs with priorities, delays and idempotency keys; workers that
lease them; retries with backoff; a `Runner` for handlers; events; and stats. It has its own suite
(`npm test`), and its README describes the rules.

A job fails for good after its last attempt, or when a lease runs out on it, and then it sits there with
status `failed`. On-call has no list of these jobs, cannot tell why each one died, and cannot run them again
once the bug is fixed. Some failures, such as an address that does not exist, are not worth retrying at all.

What must hold after your change:

1. Whenever a job fails for good, the queue keeps a *dead letter* for it:
   `{ jobId, type, payload, attempts, lastError, reason, diedAt }`.
   - `reason` is one of:
     - `max_attempts`: `fail` was called on its last attempt;
     - `lease_expired`: a lease ran out on its last attempt (`lastError` is `lease expired`, as today);
     - `non_retryable`: see point 2.
   - `diedAt` is the time it failed for good.

   The job's status stays `failed`. Right after the job's `failed` event, the queue emits `dead_lettered`,
   with the reason as its detail.
2. Failures not worth retrying:
   - `fail(jobId, workerId, error, options?)` takes `{ retryable: false }` to fail the job for good at once,
     however many attempts remain.
   - `errors.ts` exports `PermanentError`, an `Error` built with a message. When a handler run by `Runner`
     throws one, its job fails this way. Any other error is retried as today.
3. `deadLetters(type?)` lists the dead letters oldest first, ties in the order they died. Given `type`, it lists
   only that type's.
4. `redrive(jobId)` puts a failed job back:
   - its status is `queued`, with no attempts made, no `lastError`, no lease and no `finishedAt`, and it is
     available now;
   - it keeps its id and idempotency key;
   - its dead letter is removed, and the queue emits `redriven`.

   A job that is not failed is refused with `not_dead`; one that does not exist, with `unknown_job`.
   `redriveAll(type?)` redrives every dead letter (of that type), oldest first, and returns how many.
5. `purgeDeadLetters(olderThanMs)` deletes every dead letter that died at least `olderThanMs` ago, together
   with its job:
   - afterwards `job(id)` refuses with `unknown_job`, and the job's idempotency key is free for a new job;
   - it emits `purged` for each, and returns how many it deleted;
   - `olderThanMs` must be a whole number of at least 0 (`invalid_option`).
6. `stats()`, and each entry of `statsByType()`, gain `deadLetters`: how many dead letters there are (of that
   type).

Everything else is unchanged, and the existing suite keeps passing.
