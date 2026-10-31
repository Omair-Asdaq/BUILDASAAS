# ADR 0010 — A run's request travels in the job payload

Status: partially superseded by the pending-dispatch decision in `docs/final-audit/DECISIONS.md`.
Date: 2026-10-03.
Related: `docs/SYSTEM-RISKS.md` R52 and R8, ADR 0002 (BullMQ control plane), `docs/VERIFYING.md`.

The job still carries the request, but the producer now also stores the complete pending request
with its run in PostgreSQL so an interrupted enqueue can be retried. The descriptions below record
the historical decision and are not the current recovery guarantee.

## Context

The queue, the worker and the executor each worked, but nothing joined them. `BullMqEngine.start`
had exactly one caller — a test — and the job data (`{ runId, kind? }`) did not carry what the
executor needs (`actor`, `stages`). The only mapping was a caller-supplied `resolve` that the one
test filled with `stages: []`.

So no production code could start a run, and two designs were possible for making one able to:

- the worker re-reads a projection the producer wrote, or
- the request travels with the job.

The first is timing-dependent: it puts a database write between the enqueue and the consume, which is
exactly the write-then-enqueue race R8 describes. A latent race that exists only because of an
ordering is not fixed by getting the ordering right.

## Decision

**The immutable request travels in the job payload.** `WorkflowJobData` and `WorkflowStartOptions`
become generic over the request:

- `BullMqEngine<TRequest>` carries `WorkflowJobData<TRequest>.request`, and `start` takes the whole
  request rather than a run id and a kind.
- `apps/worker`'s `buildProcessor(executor)` is the only mapping. It reads the request off the payload
  and **fails loudly** when a job carries none, rather than executing an invented run.
- `apps/orchestrator`'s `startRun(engine, request)` is the producer entry point.
- The `run.started` append stays where it was: in the executor, in the worker. It is a consumer
  write, and it is the run's first record, not a prerequisite for it.

The workflow package stays generic — it does not import the run's domain type — so the control plane
knows nothing about what it carries.

## Consequences

- The worker reads nothing the producer wrote, so the race has no mechanism left to fire. This is
  asserted, not assumed: a gated test enqueues with no worker running, proves the producer added zero
  rows for that run, and then starts a worker which completes the run from the payload alone.
- A job is self-describing in the queue, which makes a stuck run inspectable without the database.
- The request is now duplicated — once in the queue, once in the trace/event trail. That is accepted:
  the payload is bounded by the request, and it is removed on completion or bounded on failure.
- Changing the request shape is now a change to the job contract, which the worker asserts at the type
  level so a mismatch fails at typecheck rather than at runtime.

## Alternatives rejected

- **The worker re-reads a projection.** The only reason the race in R8 can exist. It also makes the
  event log a read model for dispatch, which needs read-your-writes handling the event log does not
  provide (it appends under an advisory lock on one connection and reads on another).
- **Producer writes an intent row, then enqueues.** The original hazard, kept only as a documented
  latent risk; there is no reason to introduce a dependency the worker does not need.
- **The worker looks the run up from the event log.** Same objection: the log is an audit trail, not
  a dispatch store, and reading a just-written row is not guaranteed here.
