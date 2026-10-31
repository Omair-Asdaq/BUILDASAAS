# Audit session context

The authoritative audit worktree is `BUILDASAAS-final-audit` on `final-audit`, based on `e7fa6badf5c5bd4fc0833d9b851054fb37709cff`. The dirty `BUILDASAAS` checkout is separate and must be preserved. At each handoff read the latest section of `PROGRESS.md`, check Git status and recent commits, and verify the current blockers. Never print or commit model credentials.

One small real model-backed demonstration was performed before later fixes; its evidence and limits are in `04-DEMO-RUNBOOK.md`. Pending dispatch recovery has subsequently been tested with isolated PostgreSQL/Redis and a fixture handler. The full audit, a clean-clone rehearsal, post-fix live-model demonstration and final repository-wide verification remain incomplete. The readiness verdict is NOT READY.

High priorities: remaining unbound handler authority and mesh policy (FA-013); worker-crash/started-run recovery, fencing and ambiguous effects (FA-001/FA-003); clean reproducibility and an honest benchmark. The separate stale-run sweep reports suspicions and deliberately does not claim to recover a dead worker. Preserve held-out benchmark data. Use only disposable services and obtain approval before meaningful paid model costs, production changes, deployment, push/merge or destructive operations.
