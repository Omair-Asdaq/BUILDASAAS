# Audit decisions

## 2026-10-31 — report stale runs without automatically closing them

**Problem:** The scheduled sweep treated elapsed time as proof a job was lost or a worker had died. A long-running or queued job could be marked `unresolved` while still active. A queue-state lookup would narrow the problem but still race with dispatch and cannot fence a worker that has lost its BullMQ lease.

**Decision:** Keep the sweep and record a throttled `run.reconciliation_suspected` event in the affected run's timeline after a database recheck. Do not automatically set a terminal run status from age alone. The event is an observation, not proof of a crash. The lower-level explicit resolver remains for trusted code, but no supported operator recovery workflow currently establishes that work has stopped.

**Alternative:** Preserve automatic terminalization or rely on a one-time Redis lookup. Both can produce a false verdict or allow effects after a run was closed. The later pending-dispatch change covers requests that have not started; recovery of started work additionally needs worker ownership, fencing and explicit handling of external effects, and is not claimed here.

**Consequence:** Live work is not closed by the sweep merely for being old. Truly lost work may remain pending or running indefinitely; notice generation and operator investigation are not automatic recovery. Audit events can recur once per stale run per hour. See FA-001 and `PROGRESS.md` for tests and residual risks.

**Rollback:** Reverting this change restores age-only terminalization and its known false-verdict defect. Do not restore it as a reliability improvement without a tested liveness and fencing mechanism.

## 2026-10-31 — approval acknowledges failed verification instead of overriding it

**Problem:** The revision-exhaustion handoff allowed an approved operator decision to bypass required failed checks and make the whole run succeed. Review could also succeed with no recorded passing evidence or code candidate. This contradicts the audit's required-verification invariant.

**Decision:** Preserve the approval handoff for acknowledgment and manual follow-up, but keep the run `unresolved` when checks or review did not pass. The later review handler must have passing evidence and the code stage's candidate verdict. A human acknowledgment is recorded as such, not as successful verification.

**Alternative:** Keep the previous override and add a warning. That would still present an unverified candidate as a successful run and can be mistaken for passing acceptance. A future exception mechanism would need a distinct, clearly labeled outcome and an explicitly defined policy; the current status model has no such verdict.

**Consequence and rollback:** Existing workflows relying on approval to force success must now repair and reverify the candidate. A restart that loses in-memory candidate state fails closed; recovery remains incomplete. Reverting restores the demonstrated false-success path.

## 2026-10-31 — retain pending requests until execution starts

**Problem:** A producer could persist an intent, then fail or crash before enqueueing the only copy of its request. The remaining pending ID could neither be submitted again through the public API nor reconstructed.

**Decision:** Store the request snapshot, target queue and retry settings atomically with the pending run; have each worker periodically dispatch a bounded batch for its own queue using the run ID as BullMQ's job ID. Clear the request at the guarded start transition. Internal retries accept only an identical serialized request on the same queue. Public duplicate IDs continue to receive HTTP 409. No cross-database transaction or exactly-once guarantee is claimed.

**Alternatives:** Retrying only inside the API cannot recover an API crash, and marking old pending runs failed would make a claim about queue liveness that has not been established. A more general outbox with fenced worker leases would address more failure cases but adds unverified mechanisms beyond the immediate loss window.

**Consequences:** Accepted requests can wait through a Redis outage and are eligible for later dispatch; they require a worker to be online. Payloads may contain sensitive task content and remain in PostgreSQL until start. Historical rows without payloads, started work, retained failed jobs, Redis connection shutdown and arbitrary external effects remain limitations. Retry equality is bytewise JSON serialization, so semantically equivalent reordered input can be rejected safely.

**Rollback:** Reverting the application change restores the demonstrated loss window. The additive migration can remain in place if rolling back; no historical payload should be fabricated. See FA-003 for evidence and limitations.

## 2026-11-06 — proposed durable delivery binding (FA-100; decision pending)

**Current evidence:** `PostgresRunStore.requestNew` stores a JSONB request and queue with a pending run, but `start` accepts an ID and attempt alone, clears the JSONB request and changes either a pending or running row to `running`. The worker accepts a request from the queue. An isolated PostgreSQL fixture demonstrated that an altered request with a matching ID could reach a fake handler. The submission-only `matchesDispatchRequest` uses JSONB while a payload is present and a byte-serialization fingerprint after it has been cleared; the latter is not a canonical JSON identity.

**Proposed boundary:** For requests with a retained authoritative payload, compare the complete request and actual queue to the durable record *inside the same database transaction and row lock* that handles cancellation or starts execution. A mismatch or unavailable identity must reject the delivery before any run status, event, policy decision or effect can be changed. Preserve a canonical durable identity through retries and clear sensitive content under an explicit retention policy after it is no longer required. A separate read followed by the existing `start` is insufficient because it can race, and checking only the envelope ID is insufficient. Queue identity must come from worker configuration, not a field asserted by the message itself.

**Legacy choice still required:** Existing running rows may already have lost their request JSONB. The old fingerprint is based on raw JSON serialization and cannot establish semantic equality after JSONB reordering. (A) Reject unverifiable deliveries and require operator investigation or resubmission; this protects integrity but can interrupt recovery. (B) Permit a documented compatibility path; this preserves some existing jobs but leaves those deliveries susceptible to altered payloads. Do not fabricate a payload or silently claim either behavior is safe. Retention duration, access to retained task data and cleanup also need an explicit operational policy.

**Concurrency and rollout:** Identity matching is not a worker lease or a fence against duplicate side effects; even identical deliveries can overlap under the existing at-least-once queue semantics. An old worker can bypass a new application-only check. Coordinate migration and worker draining before enabling enforcement, including all service startup migration paths (FA-097). A lost database response after commit must be treated as an ambiguous outcome and reconciled, not assumed absent.

**Verification required before enabling:** isolated PostgreSQL tests for matching and altered requests, JSONB key reordering, wrong queues, missing/legacy identities, cancellation races, concurrent deliveries and lost-response handling; real isolated Redis and worker tests for retry and restart; regression checks that rejected deliveries cannot mutate the named run; and retention/privacy review. The fake processor and temporary-table reproductions already recorded in FA-100 do not prove these properties. No schema, execution or legacy behavior is changed by this proposal.

**Preparation:** A separately callable `PostgresRunStore.startBound` performs the matching guarded update and retains the request. A verified pending cancellation and its `run.canceled` event now commit in one transaction; a canceled running row is refused to avoid closing potentially active work. PostgreSQL fixture tests cover ordinary cases, a failed event insert and waiting on a row lock. The legacy decision and retention/cleanup policy are still pending. Matching start is not exclusive worker ownership and does not by itself fence duplicate effects.

**Experimental opt-in:** `RunExecutor` supports the bound-start callback, and worker bootstrap now installs it only when `WORKER_DELIVERY_IDENTITY=strict`; the default `legacy` keeps the live vulnerability. The configured worker queue is captured by the callback. Strict mode refuses unverifiable existing rows and retains payloads, including after terminal state; operators must account for both before using it. The callback contract requires transactional verification and cancellation audit; an arbitrary implementation cannot be assumed safe. Actual Redis/worker bootstrap, retention/cleanup and mixed-version rollout remain unverified, so this is not a production security claim.
