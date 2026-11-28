# DEEP_REVIEW resolution — 2026-11-28

`DEEP_REVIEW.md` was generated on 2026-10-26 at `3d2897e` (branch `adaptive-orchestration`). The current
tree is a later branch with the review's blockers and high bugs addressed. This is the current status,
with the file and the test that proves each item; it is not a claim that the review's snapshot was
already fixed.

## Fixed in the current tree

| Review item | Current evidence |
|---|---|
| **B1 — the agentic mesh has no production caller** | `apps/worker/src/mesh-path.ts` builds the mesh from the roster; `apps/worker/src/main.ts` loads `AGENT_MESH=1` and registers the executor's mesh port. Tests: `apps/worker/src/mesh-path.test.ts` (6), `apps/worker/src/seven-stage-loop.test.ts`. |
| **B2 / H3 — `require_approval` is a dead end** | `RunExecutorDeps` carries a `StageApprovalHandoff`; `executor.ts` raises `[action on resource]`, waits and runs the stage only on `approved`, and records denied/blocked honestly. Tests: `packages/runtime/src/executor.test.ts` (17). |
| **B3 / H1 — the alert rollback can never be approved** | The rollback port owns the approval: `remediation-job.ts` computes `approvalOperation('rollback', target)`, and `DeploymentService.rollback` re-authorizes with the deployment's provenance and the same operation. `remediation.integration.test.ts` seeds only `rollback web to staging`. Unit tests: `packages/operations/src/remediation.test.ts` (22). |
| **B4 / H2 — template checks reported as verified gates** | `packages/pipeline/src/pipeline.ts` exposes `templatesWellFormed` and `verified: false`; `allGatesPassed` is gone. The phase artifacts remain labelled templates. Tests: `packages/pipeline/src/pipeline.test.ts` (5). |
| **B5 — phase stores only used by integration tests** | `packages/pipeline/src/persist.ts` and `PHASE_PATH=1`'s `phases-persist` write the relational projection and the phase artifacts in one transaction. Unit tests: `packages/pipeline/src/pipeline.test.ts`, `worker-path.test.ts` (6); the DB-gated `persist.integration.test.ts` is exercised by tier 3. |
| **S1 — nothing starts API + worker + Postgres/Redis** | `pnpm stack` (`scripts/run-stack.mjs`) boots Postgres, Redis, the API and the worker, waits for Postgres/Redis, builds if needed and stops the processes on Ctrl+C. Smoke in this pass: API listened on 8787; worker ready with 2 phase handlers; both compose services healthy; containers then removed. |
| **S4 — nothing deploys a built workspace** | `IMAGE_BUILD_*` and `imageBuildStageHandlers` package a reviewed run into an image; a deploy stage with `fromRun: true` deploys exactly that image (`packages/deployment`). |
| **S5 — semantic retrieval is lexical-only** | `apps/worker/src/retrieval-embedder.ts` wires `SEMANTIC_RETRIEVAL=local-model` or `gateway`; the worker passes the embedder to the governor, and an unavailable gateway degrades to lexical with a recorded reason. |
| **S6 — placeholders unlabelled** | `README.md` and `docs/ROADMAP.md` now name the concept axes, `splitPlan` and `echoWorker` as declared stand-ins. |
| **S7 — self-test counts contradict the code** | The CLI reports **64** checks; `docs/VERIFYING.md`, `docs/ROADMAP.md` and `AGENTS.md` all state 64. |
| **N1 — approvals 200 for a missing run** | `apps/api/src/app.ts` checks the run first and returns 404; `apps/api/src/app.test.ts` asserts it (19 tests). |
| **N2 — R52 headed blocker while mitigated** | `docs/SYSTEM-RISKS.md` R52 is headed **mitigated**, with the evidence on the same entry. |
| **N3 — insertion-order path cache** | `apps/worker/src/agent-path.ts` refreshes recency on a hit and evicts the least recently used entry; `agent-path.test.ts` (53) covers the cap. |

## Still open / external

- **S2 — the pre-registered D-on-held-out comparison** is a research claim, not a code defect; it is not
  run. The review's criterion 2 remains unmet.
- **Tier 3 passed** in this pass: `pnpm verify:db` against the compose Postgres/Redis ran **27 gated
  suites across 7 packages**, with 7 Docker/embedding suites declared GATED OFF and named. The
  B5 proof (`persist.integration.test.ts` 2), the B3 proof (`remediation.integration.test.ts` 3), and
  the agent-path/mesh/phase-path suites all RAN and passed; `verify:db OK`; the containers were removed.
- **External blockers:** installer signing (no certificate on this host), provider-hosted embeddings
  (the provider has no embeddings route), an NVDA/VoiceOver pass, the host's 10-minute foreground cap,
  and the held-out/test corpus budget — see `docs/evidence/semester-2026-11-25/HELD-OUT-PREFLIGHT-2026-11-28.md`.

## Tests run for this resolution

- `pnpm --filter @buildasaas/runtime exec vitest run src/executor.test.ts` — **17 passed**.
- `pnpm --filter @buildasaas/operations exec vitest run` — **26 passed**.
- `pnpm --filter @buildasaas/worker exec vitest run src/mesh-path.test.ts src/agent-path.test.ts` —
  **59 passed**.
- `pnpm --filter @buildasaas/pipeline exec vitest run` — **14 passed, 2 DB-gated skipped**.
- `pnpm --filter @buildasaas/api exec vitest run src/app.test.ts` — **19 passed**.
- `pnpm stack` smoke — API on 8787, worker with 2 phase handlers, Postgres/Redis healthy; stopped and
  containers removed.
- `pnpm verify:db` against the compose Postgres/Redis — **27 gated suites across 7 packages RAN**;
  `verify:db OK`; 7 Docker/embedding suites declared GATED OFF (DEPLOYMENT_DOCKER, SANDBOX_DOCKER,
  LOCAL_EMBEDDING); the containers were removed.
- The full benchmark/runtime suites and the typecheck/lint/docs gates are recorded in the 51/52 campaign
  evidence; this pass did not rerun the paid campaign.
