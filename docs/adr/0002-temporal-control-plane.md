# ADR 0002 — Temporal as the durable control plane

- Status: accepted
- Date: 2026-09-28

## Context
The master loop runs for days, spans many stages, waits on human approvals, and must
survive restarts and retries without duplicating side effects.

## Decision
Use Temporal (TypeScript SDK) as the durable control plane. Each phase is a workflow;
each stage is an activity or child workflow. Human approvals and monitoring windows use
signals and durable timers.

## Consequences
- Durable, resumable, retryable execution; idempotency is achievable per activity.
- Native human-in-the-loop via signals.
- Operational cost of running Temporal.
- Documented fallback: Postgres-backed task graph + BullMQ, preserving the same stage
  contracts, for lower-ops deployments.

## Alternatives considered
- Ad-hoc queue + database state machine: more control, much more bespoke reliability work.
- Cron + scripts: insufficient durability and observability.
