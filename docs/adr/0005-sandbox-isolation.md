# ADR 0005 — Sandbox isolation for untrusted execution

- Status: accepted
- Date: 2026-09-28

## Context
The system generates and executes code, installs third-party dependencies, runs
adversarial tests, and performs risky experiments. None of this may affect the control
host or other products.

## Decision
Run all code generation, builds, tests, scans, benchmarks, and experiments in ephemeral
Docker/gVisor sandboxes (Firecracker optional) with CPU/memory/time limits, egress
deny-by-default, task-scoped secrets, and pre/post snapshots enabling restore.

## Consequences
- Strong isolation; blast radius contained.
- Snapshot/restore makes risky operations reversible.
- Trade-off: sandbox orchestration and warm-pool management add complexity and cost.

## Alternatives considered
- Host execution with limits: unacceptable risk.
- Remote ephemeral VMs only: viable, adds latency and cost; sandbox adapter keeps the
  option open.
