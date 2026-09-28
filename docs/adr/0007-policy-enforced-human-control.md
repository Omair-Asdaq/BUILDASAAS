# ADR 0007 — Policy-enforced human control

- Status: accepted
- Date: 2026-09-28

## Context
An autonomous system with real budgets, credentials, and production access must not be
able to take irreversible, costly, or sensitive actions on its own.

## Decision
Make a Policy & Governance subsystem first-class. Every side-effecting action passes
`authorize(actor, action, resource, context)` returning allow/deny/require_approval.
Budgets, secret leases, irreversible-operation guards, snapshots, kill switches, and an
audit log are enforced at the boundaries, not delegated to agents.

## Consequences
- Irreversible/sensitive actions always involve a human.
- Costs are bounded; secrets never leak to agents or logs.
- Fail-closed on policy-engine outage.
- Trade-off: some automation is gated, adding latency and human load by design.

## Alternatives considered
- Prompt-level guardrails only: trivially bypassable; rejected.
- Post-hoc auditing only: too late for irreversible actions; rejected.
