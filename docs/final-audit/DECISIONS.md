# Audit decisions

## 2026-10-31 — report stale runs without automatically closing them

**Problem:** The scheduled sweep treated elapsed time as proof a job was lost or a worker had died. A long-running or queued job could be marked `unresolved` while still active. A queue-state lookup would narrow the problem but still race with dispatch and cannot fence a worker that has lost its BullMQ lease.

**Decision:** Keep the sweep and record a throttled `run.reconciliation_suspected` event in the affected run's timeline after a database recheck. Do not automatically set a terminal run status from age alone. The event is an observation, not proof of a crash. The lower-level explicit resolver remains for trusted code, but no supported operator recovery workflow currently establishes that work has stopped.

**Alternative:** Preserve automatic terminalization or rely on a one-time Redis lookup. Both can produce a false verdict or allow effects after a run was closed. A durable dispatch protocol plus worker ownership, fencing and explicit handling of external effects could support stronger recovery, but requires a broader design and failure testing; it is not claimed here.

**Consequence:** Live work is not closed by the sweep merely for being old. Truly lost work may remain pending or running indefinitely; notice generation and operator investigation are not automatic recovery. Audit events can recur once per stale run per hour. See FA-001 and `PROGRESS.md` for tests and residual risks.

**Rollback:** Reverting this change restores age-only terminalization and its known false-verdict defect. Do not restore it as a reliability improvement without a tested liveness and fencing mechanism.
