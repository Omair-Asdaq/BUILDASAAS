# AGENTS.md — how to work in this repository

This is the operating guide a fresh coding session reads first. `docs/AGENTS.md` is something else:
the design of the product's own agent mesh (roles, contracts, tools). The design of record lives in
`docs/`; this file is the short map to working here.

## What this is

An autonomous SaaS builder: a control plane (Postgres + BullMQ) that runs authorised stages, a
knowledge plane (Postgres + pgvector, hash-chained event log), a deny-by-default policy engine with a
human approval inbox, a Docker-isolated agent path, a research path, a deployment subsystem, an
operator console, and a benchmark harness that measures configurations A–D. The monorepo under
`apps/` and `packages/` is the implementation; the phase pipelines are libraries and the benchmark is
the measurement harness.

## Quick start

Requires Node >= 20, pnpm >= 9, and Docker for the local services.

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm verify            # build + typecheck + lint + offline tests + the docs gate
pnpm app               # BUILDASAAS desktop control plane (Electron + Vite)
pnpm app:audit         # Playwright Electron + axe + screenshots for the app
pnpm stack             # headless API + worker + Postgres/Redis (--dry-run prints the plan)
```

## Verification: evidence, not confidence

Stop at the tier the change needs, but never claim a tier you did not run. A skipped suite is not a
pass. The full procedure is in `docs/VERIFYING.md`.

| Tier | Command | Proves |
|---|---|---|
| 0/1 | `pnpm --filter <pkg> typecheck && pnpm --filter <pkg> test`, or `pnpm test:pkg <pkg>` | the package compiles and its tests pass, with dependencies freshly built |
| 2 | `pnpm verify` | build, typecheck, lint, all offline tests, and the docs gate |
| 3 | `docker compose up -d`, then `DATABASE_URL=… REDIS_URL=… pnpm verify`, then `pnpm verify:db` | the DB- and Redis-gated suites actually ran |
| 4 | `LIVE_MODEL=1 pnpm --filter @buildasaas/model-gateway test` | the live provider path works |
| 5 | CI (`.github/workflows/ci.yml`) | the same on a clean machine |

`pnpm verify:db`, `pnpm verify:docs`, `pnpm verify:benchmark` and `pnpm verify:live` exist because a
check must be able to fail. The benchmark self-test reports 64 checks; `docs/VERIFYING.md` and
`docs/ROADMAP.md` state that number.

## Hard constraints

- **Never feed the test split or the held-out corpus to training.** `benchmark/src/training.ts`'s
  `assertNoTestFeedback` refuses it; do not route around the guard.
- **Never run a test-split or held-out benchmark run** without the recorded freeze marker, the
  owner's confirmation and three repeats. A refusal is the default, not an obstacle.
- **Every side-effecting action goes through `PolicyEngine`.** Irreversible, sensitive and over-budget
  actions require human approval; the kill switch is checked first.
- **Generated code runs only in `packages/sandbox`.** No host mounts, no network by default, no
  secrets printed — not even a key's length.
- **Do not weaken a test, gate, lint or policy to make a change pass.** Fix the change. Do not edit a
  hidden acceptance suite to fit a run; benchmark task material is data.
- **A claim in `docs/` that the code owns is checked** by `pnpm verify:docs` (paths, links, scripts,
  migration ids). Update the doc with the code.
- **Use `pnpm test:pkg` for a package that consumes another workspace package** (M17). A bare
  `pnpm --filter <pkg> test` can resolve a stale `dist`.
- **Do not overwrite in-flight work.** Check `git status` first; the tree is often dirty.

## Where things are

| Path | What |
|---|---|
| `apps/api`, `apps/worker`, `apps/orchestrator`, `apps/control-ui` | control plane, queue host, producer, operator console |
| `apps/harness-desktop` | BUILDASAAS: local Electron control plane (projects, runs, approvals, costs, artifacts, chat) plus the Harness Lab |
| `packages/runtime` | `RunExecutor`, the agent path, adaptive orchestration |
| `packages/policy`, `packages/approvals` | deny-by-default authorizer, human gates |
| `packages/memory` | migrations, event log, stores, lessons, retrieval |
| `packages/model-gateway`, `packages/sandbox`, `packages/deployment` | guarded providers, isolation, release lifecycle |
| `packages/agent-runtime` | the agent mesh (a library; see `PROGRESS.md`) |
| `benchmark/` | task corpus, dev/test split and freeze, configurations A–D, metrics, training, self-test |
| `docs/` | design of record, ADRs, verification runbook, risks |

## Topic documents — read the one that matches the task

- `docs/ARCHITECTURE.md` — planes, loop, failure handling.
- `docs/ROADMAP.md` — phases and milestones; what is delivered.
- `docs/VERIFYING.md` — the tiers and what each one proves.
- `docs/EVALUATION-BENCHMARK.md` — corpus, split, configurations, metrics, training.
- `docs/POLICY-AND-GOVERNANCE.md` — actions, budgets, secrets, guards.
- `docs/DATA-MODEL.md` — entities and migrations.
- `docs/AGENTS.md`, `docs/AGENTIC-MESH.md`, `docs/AGENT-PROFILES.md` — the product's own agents.
- `docs/adr/` — decisions, with their rejected alternatives.
- `apps/harness-desktop/README.md` — run, package and audit BUILDASAAS; `UI-REVIEW.md` is its
  evidence-backed UI audit and live-path verification gap.

## Session protocol

1. **Clock in.** Read `PROGRESS.md`; run `git status`; run the tier your change needs.
2. **One feature at a time.** Finish and verify one behaviour before starting the next.
3. **Clock out.** Run build, typecheck, lint and the relevant tests; update `PROGRESS.md`; remove
   debug code and temporary files; leave no service or dev server running.
4. **Report the evidence.** Name the command, its result, and anything you could not run. An
   unverified claim is not a result.
