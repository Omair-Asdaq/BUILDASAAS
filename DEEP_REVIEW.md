# Deep review — BUILDASAAS

Generated: 2026-10-26. Repository: `C:\Users\abort\Desktop\projectts\AI SAAS BUILDER\BUILDASAAS`
(canonical checkout). The sibling worktree `BUILDASAAS-bigrepo` was not read and not touched.

| | |
|---|---|
| Branch | `adaptive-orchestration` |
| Commit | `3d2897e5b4fe1b5750bf1a273da586363e75d715` (`3d2897e`) |
| Working tree | **dirty** — 11 modified tracked files, plus this report as a new untracked file (see §1.3) |
| Toolchain | Node `v24.15.0`, pnpm `12.6.0` (declared `pnpm@12.6.0`), turbo `2.11.4` |
| Workspace | 27 projects: 4 apps, 22 packages, 1 benchmark harness |

---

## 1. Snapshot

### 1.1 What the project is

An autonomous "SaaS builder": a control plane (Postgres + BullMQ) that runs **runs** made of
authorised **stages**, a knowledge/memory plane (Postgres + pgvector, hash-chained event log), a
deny-by-default policy engine with a human approval inbox, a Docker-isolated agent path that
plans → codes → tests → reviews generated code, a research path that reads operator-supplied web
pages, a deployment subsystem, an operator console (React), and a benchmark harness that measures
configurations A/B/C/D against a task corpus.

### 1.2 Commands run and exact results

All commands were run from the repository root with dependencies already installed. Nothing was
installed, migrated, seeded or deployed.

| Command | Result |
|---|---|
| `git rev-parse --abbrev-ref HEAD` / `HEAD` | `adaptive-orchestration` / `3d2897e5b4fe…` |
| `git status --short` | 11 modified files (§1.3) |
| `pnpm build` | **PASS** — `Tasks: 27 successful, 27 total` (22 cached, 5 executed), 9.4 s |
| `pnpm typecheck` | **PASS** — `Tasks: 49 successful, 49 total` (30 cached), 16.5 s |
| `pnpm lint` (`eslint .`) | **PASS** — no output, exit 0 |
| `pnpm test` | **PASS (replayed)** — `Tasks: 49 successful, 49 total`, `Cached: 49`, `FULL TURBO`, 248 ms. Turbo replayed logs from an earlier execution with the same inputs; those logs show benchmark 324 passed/8 skipped, worker 125 passed/16 skipped, api 24, orchestrator 39, deployment 76 passed/10 skipped, agent-runtime 89, etc. Because this was a cache replay, I forced a real re-run of the two packages touched by the uncommitted work: `npx turbo run test --filter=@buildasaas/policy --filter=@buildasaas/worker --force` → **`Tasks: 16 successful, 16 total`, `Cached: 0`** |
| `pnpm verify:docs` | **PASS** — `verify:docs OK — every code-owned claim in the docs checks out.` |
| `node scripts/verify-db.mjs --self-test` | **PASS** — rejects a skipped gated suite |
| `pnpm verify:live` | **PASS** — `verify:live OK — 9 check(s). No model was called and no request left this machine` |
| `node benchmark/dist/cli.js self-test` | **PASS** — `benchmark self-test OK — 61 check(s) passed` |
| `pnpm verify:db` | **NOT RUN** — needs Postgres + Redis. No service was started (rule: non-mutating only). The 22 gated `*.integration.test.ts` suites and 3 declared-GATED-OFF suites therefore did not execute in this review; they are proven only in CI. |
| `pnpm verify` (the whole chain) | **NOT RUN as one command** — its parts were run individually; `verify:db` is the missing link above. |

Skipped suites observed in the test log (not passes): every `DATABASE_URL`/`REDIS_URL` gated suite
(`integration suite skipped — missing DATABASE_URL, REDIS_URL`), `docker.integration.test.ts`
(4 skipped), `docker-compose.integration.test.ts` (3), `deployment.integration.test.ts` (7),
`acceptance-image.integration.test.ts` (8, `LIVE_ACCEPTANCE_DOCKER=1` unset), and the live model
smoke test (`LIVE_MODEL` unset, excluded by `packages/model-gateway/vitest.config.ts`).

### 1.3 The tree is dirty: in-flight work

11 tracked files are modified and uncommitted:

```
 benchmark/src/live-executor.test.ts          | 25 ++++++
 benchmark/src/live-executor.ts               | 47 +++++++++---
 benchmark/src/types.ts                       |  9 ++
 docs/DATA-MODEL.md                           |  2 +-
 docs/POLICY-AND-GOVERNANCE.md                |  3 +
 packages/memory/src/governance.integration.test.ts | 20 +++++
 packages/memory/src/migrations.ts            |  8 ++
 packages/memory/src/policy-decision-store.ts | 10 +-
 packages/policy/src/engine.ts                | 39 +++++++++-
 packages/policy/src/index.test.ts            | 24 ++++++
 packages/shared-types/src/index.ts           |  5 +
```

Two features are in flight, both coherent and green under build/typecheck/lint/test:

1. **`PolicyEngine.policyHash` + `policy_decision.policy_hash`** (migration `0018_policy_decision_hash`).
   A canonical hash of every action set, static kill switches, breakers and budget; recorded on each
   decision and persisted (`packages/policy/src/engine.ts:62-100`, `packages/memory/src/migrations.ts`
   `0018`, `packages/memory/src/policy-decision-store.ts`).
2. **`<prefix>REASONING_EFFORT` on a benchmark live route**, recorded on the run record
   (`benchmark/src/live-executor.ts`, `benchmark/src/types.ts:190-200`).

Both are additive and documented in the same diff (`docs/DATA-MODEL.md`, `docs/POLICY-AND-GOVERNANCE.md`).

### 1.4 Recent commits (what was being attempted)

```
3d2897e docs(benchmark): the held-out CLI work is done; say what is left
3d13812 docs(benchmark): how the learned-router table is fitted
096b570 feat(model-gateway): a route target may carry a default reasoning effort
7c6cc8d feat(control-ui): the run page shows an adaptive run's orchestration
ca43025 docs: the self-test count and its D and held-out checks
2e47c8b feat(benchmark): self-test refuses fitting a router on a held-out record
add8eb0 feat(worker): POLICY_DECISIONS=persist writes each policy decision
4bf6db6 feat(api): GET /api/knowledge/regressions serves the failure analysis
16840d6 feat(memory): analyzeFailures groups recorded failures by file and test
959e5c1 feat(runtime): a rejected revision's failure names its files and tests
```

The last commits extend **configuration D (adaptive orchestration)** — routing, outcomes, a learned
router ablation — and its evidence tooling, not the core control plane. This is a mature,
documentation-heavy phase of work: every commit carries a rationale and most close a named risk.

---

## 2. Where we are

### 2.1 Architecture map (each module and how it connects)

| Module | Responsibility | Connects to |
|---|---|---|
| `packages/shared-types` | Domain unions (`RunStatus`, `TrustLabel`, `PolicyDecisionRecord`) | everything |
| `packages/contracts` | zod wire contract API ↔ console; `agentPathStages`, `researchStages`, `productStages`, `adoptedScopeStages` | `apps/api`, `apps/control-ui` |
| `packages/workflow` | BullMQ queue/worker over Redis: retries+backoff, `ConsecutiveFailureBreaker`, bounded job retention, `status()` resolved from the run record | `apps/api` (producer), `apps/worker` (consumer) |
| `packages/policy` | Deny-by-default authorizer: kill switch → trust → breakers → allowlist → budget → human-only → irreversible/sensitive; `policyHash` | runtime executor, deployment service, research/agent paths |
| `packages/approvals` | In-memory `ApprovalGate` (role-resolved, timeout escalates), `approvalPatterns` analysis | orchestrator, memory governor, tests |
| `packages/model-gateway` | BYOK gateway: exact/semantic/embedding caches, two-phase token + per-route USD budgets, retries, streaming, SSE, guarded transport (SSRF) | agent path, research path, benchmark, orchestrator |
| `packages/memory` | Migrations `0001–0018`, hash-chained event log with tip anchor, run/deployment/approval/kill-switch/alert/knowledge stores, effect ledger, `MemoryGovernor` (layered knowledge), retrieval, regressions | worker, api, runtime, deployment |
| `packages/runtime` | `RunExecutor` (authorize → claim effect → run handler → complete, `StageOutcome`), the agent path (plan/code/test/review + bounded revision loop), workspace/snapshot, artifacts, **adaptive orchestration** (profile/router/escalation/anomaly/outcomes) | worker, orchestrator, benchmark |
| `packages/sandbox` | Hardened `docker run` args (cap-drop, no-new-privileges, read-only, tmpfs, `--network none`), path guards (realpath), snapshot/restore, allowlisting CONNECT egress proxy | runtime agent path, worker |
| `packages/deployment` | Lifecycle `requested→preparing→deploying→verifying→succeeded` with `rejected`/`blocked`/`unresolved`, preflight, identity-by-digest verification, reconciliation, compose + simulated providers | worker stage handlers, remediation loop |
| `packages/agent-runtime` | Hub-and-spoke `AgentMesh`, `Orchestrator` (independent-family review, memory), adversarial red-team, cards | **only tests** (see B1) |
| `packages/research` | Phase 1: plan/sources/collect/normalize/problems/signals/opportunities/evidence, polite fetcher (robots, per-hop guard, DNS check), quote-verified model extraction, clustering, spec drafting | `apps/worker/src/research-path.ts` |
| `packages/{concepts,spec,architecture,implementation,verification,operations,growth,pipeline}` | Phases 2–8 as deterministic template generators + gates | `MasterPipeline` (library only) |
| `packages/evaluation`, `observability` | Eval harness + judge calibration; tracer/scrubber/alerts/KPI | everywhere |
| `apps/api` | Hono control plane: runs, events, approvals, kill switch, alerts, governance patterns, regressions, SSE stream; bearer auth (constant-time) | Postgres stores, BullMQ producer |
| `apps/worker` | Boots pool, migrations, policy (live kill switches, persisted decisions), approval handoff, agent path, research path, deployment, 4 scheduled jobs (reconcile, deployment-reconcile, remediation, maintenance), graceful shutdown | queue, stores, sandbox, models |
| `apps/orchestrator` | Producer only: validates config, opens pool, migrates, builds a gateway (to fail fast on `MODEL_*`), `startRun` with `--request <json>` | queue |
| `apps/control-ui` | Operator console: runs, run detail (timeline/usage/orchestration/scope), new run (task/research/stages), approvals + gate history, kill switch, alerts, login; live SSE updates | API through same-origin proxy |
| `benchmark` | Task corpus + held-out corpus, split/checksums/freeze, configurations A–D + 9 ablations, synthetic/replay/live executors, metrics, reporter, authoring lint, discriminate, training/learn, pass budget ledger, self-test (61 checks) | runtime, model-gateway, sandbox |

### 2.2 Features that actually work (with the chain that proves it)

1. **Producer → queue → worker execution.** `apps/api/src/main.ts` builds `PostgresRunStore` +
   `BullMqEngine` (`resolveRunStatus`), `startRun` writes the intent row then enqueues
   (`apps/orchestrator/src/index.ts:79-95`); `apps/worker/src/index.ts:buildProcessor` fails loudly on
   a job with no request and calls `RunExecutor.execute`; the executor authorises, claims the effect,
   runs the handler, completes the claim and records `run.started`/`stage.*`/`run.finished` on the
   chain. Proven by the unit tests that did run (`processor.test.ts`, 6 tests) and by
   `dispatch.integration.test.ts` (gated; skipped here).
2. **Deny-by-default policy with resolution, not declaration.** `RunExecutor.substantiateTrust`
   (`packages/runtime/src/executor.ts:406-421`) resolves a `trusted` claim through the provenance
   store; `PostgresProvenanceStore.taintOf` returns `null` for unknown ids; live-system actions from
   unsubstantiated input are refused (`packages/policy/src/engine.ts:150-162`). 89 agent-runtime and
   39 orchestrator tests pass.
3. **At-most-once stage effects.** Claim-based `stage_effect` ledger with `xmax = 0` single-statement
   claim and `applied_at IS NULL` release (`packages/memory/src/effect-ledger.ts:26-78`), wired into the
   executor's failure paths (`executor.ts:159-300`). The worker builds it with the real
   `PostgresEffectLedger` (`apps/worker/src/main.ts`), so the guarantee is active, not test-only.
4. **The agent path end to end, offline.** `pnpm verify:live` drove configuration C through the real
   plan→code→test→review path with a fake model and a fake sandbox and reported 9/9 checks, including
   "C's review ran on the reviewer's declared family" and "every request went to the injected fake".
   `packages/runtime/src/agent-path.test.ts` (and `apps/worker/src/agent-path.test.ts`, 49 tests) cover
   the revision loop, protected paths, fixed tests, QA, escalation and stop-short.
5. **Adaptive orchestration (D).** Profile → route → escalate on evidence → outcome record, with the
   router rules as data and a learned table that refuses non-dev records
   (`packages/runtime/src/orchestration/*`, `parseRouterRules` rejects unknown/missing fields at
   `router.ts:184-233`); the worker appends `orchestration.outcome` (`apps/worker/src/agent-path.ts`),
   the console renders it (`apps/control-ui/src/orchestration.ts`), and the benchmark has a
   pre-registered comparison. `router.test.ts`/`offline-route.test.ts` pass.
6. **Research path with citation-or-drop.** `apps/worker/src/research-path.ts` authorises each host as
   `web_fetch`, fetches through `PoliteFetcher`/`HttpSourceFetcher` (robots.txt, per-hop redirect
   validation, DNS-private refusal, bounded body), keeps only records whose quote is found verbatim
   (`packages/research/src/model-extractor.ts:96-137`), ranks with the model then a stated fallback, and
   records the top ten as **unverified** discoveries. 17 research-path tests pass.
7. **Approved-scope adoption.** `EventLogScopes` records an approved brief with its digest and refuses
   to resolve unless the brief hashes to the recorded digest **and** an `approved` `research.scope`
   decision names that exact operation (`apps/worker/src/adopted-scope.ts:120-170`).
8. **Deployment lifecycle with honest states.** `DeploymentService.perform` writes the intent before
   any provider call, refuses on policy/environment authority/preflight, maps a provider that *answered*
   to `failed` and one that *did not* to `unresolved` (`packages/deployment/src/service.ts:132-300`);
   verification is by observed digest (`verify.ts:60-100`); reconciliation asks the provider rather than
   re-deploying (`reconcile.ts`). 76 deployment tests pass (10 skipped, Docker-gated).
9. **Operator console + API.** 24 API tests over every route, SSE with `Last-Event-ID` resume,
   two-click kill switch, deny-requires-rationale, gate-history analysis. Typechecks and builds
   (vite, 358 kB bundle).
10. **Benchmark harness, proven in both directions.** 61 self-test checks pass, including "a suite that
    passes over the pristine snapshot is reported", "every shipped hidden suite fails on its snapshot
    and passes on a reference it ships", the freeze/confirmation/repeat refusals, and the pass-ceiling
    arithmetic.
11. **Docs gate.** `pnpm verify:docs` checks links, backticked paths, `pnpm` script names, migration ids,
    both README indexes and the risk count; its self-test proves it can fail.

### 2.3 What is *not* true despite the module list

- `packages/agent-runtime` (mesh, orchestrator, role workers, adversarial layer) has **no production
  caller** — every importer is a test (see B1).
- The phase pipelines 3–8 generate fixed template artifacts and their gates are computed over those
  literals, so they always pass (H2).
- The persistence layer for phases 1–8 (`concept`, `requirement`, `arch_*`, `impl_*`, `ver_*`, `ops_*`,
  `growth_*`, `source`, `raw_doc`, `problem`, `signal`, `opportunity`, `adr`, `eval_run`, `prompt_version`,
  `memory`, `embedding`) is created by migrations but written by **no production code** — only by
  integration tests (see B5).

---

## 3. What is left

Ordered by what blocks what. Each item names the evidence.

### BLOCKER

**B1 — Wire the agentic mesh into a running process.**
`packages/agent-runtime` is imported only by tests and by `apps/orchestrator/src/index.ts`, whose
builders (`buildAgentExecutor` at `apps/orchestrator/src/index.ts:113`, `buildRoleWorker` at
`workers.ts:45`, `buildMemoryGovernor`/`buildApprovalGate` at `memory.ts:16,30`, `buildEmbedder` at
`embedder.ts:16`, `echoWorker` at `index.ts:97`, `plannedStages` at `stages.ts:33`) have **no non-test
callers**. `apps/orchestrator/src/main.ts` only bootstraps a producer and optionally enqueues one
request; the worker never constructs a mesh. Consequence: the mesh, the 12-agent roster, the
adversarial layer and the model-backed verifier are a library, not a system. A run whose stages carry
`capability` cannot be dispatched by any process that exists here (`RunExecutor` supports it, nothing
wires it).
→ Either build the mesh in `apps/worker` (handlers + `resolveProvenance`) or state plainly that the
mesh is offline-only.

**B2 — Give `require_approval` a human path.**
`packages/runtime/src/executor.ts:136-153` turns a `require_approval` decision into a `blocked` stage
and stops the run; nothing raises an approval and there is no resume path. Only the deployment
subsystem raises its own (`packages/deployment/src/handler.ts:88-110`). Consequence: a stage whose
action is sensitive/irreversible (`packages/policy/src/engine.ts:184-196`), any run under
`breakers.humanOnly` (`:178-182`) or a budget with `overBudget: 'require_approval'` (`:246`) becomes an
`unresolved` run the operator can never approve and continue. See H3.
→ Raise the approval in the executor (same handoff the deployment handler uses) before ending the run.

**B3 — Make the alert→rollback remediation path approvable.**
`packages/operations/src/remediation.ts:751-754` requires an approval naming
`` `rollback ${resource} for alert ${alert.rule}` `` (with `resource = run:<runId>`), and then
`DeploymentService` requires a *second* approval naming `rollback <service> to <environment>`
(`packages/deployment/src/service.ts:102-107`, checked at `:204`). Nothing raises either string: the
deployment handler raises `approvalOperation(...)` only from a deployment *stage*
(`packages/deployment/src/handler.ts:98`), and the remediation loop calls `DeploymentService.rollback`
directly. The integration test seeds both strings by hand
(`apps/worker/src/remediation.integration.test.ts:180`), which is why the gap is invisible to the
suite. See H1.
→ Derive the operation from the deployment target (`approvalOperation('rollback', broken.target)`), have
the service raise the approval it needs, and delete the loop's invented string.

**B4 — Real Phase 3–8 generation, or an honest gate.**
`packages/verification/src/pipeline.ts:64-67` marks every generated test run `passed: true`, so
`coverageMet` (`:106`) is 1 by construction; `defects` are hard-coded `medium`/`fixed` and every review
is `pass` (`:70-100`), so `noCriticalDefects`/`releaseReviewPassed` cannot fail.
`packages/implementation/src/pipeline.ts:56` hard-codes the whole plan the gate at `:145` then measures;
`packages/operations/src/pipeline.ts:6,68`; `packages/growth/src/pipeline.ts:21-32` builds the trace
links it then verifies; `packages/architecture/src/pipeline.ts:194-203` gives `comp:api` every
requirement id. `MasterPipeline` then reports `allGatesPassed: phasesCompleted === 8`
(`packages/pipeline/src/pipeline.ts:66-95`). See H2.
→ Either generate from the real inputs, or rename `allGatesPassed` to `templatesWellFormed` and keep a
`verified` flag that cannot be set without evidence.

**B5 — Persist the phases, or stop shipping the tables.**
`PostgresResearchStore`, `PostgresConceptStore`, `PostgresSpecStore`, `PostgresPhaseStore`,
`PostgresEvaluationStore`, `PostgresAdrStore` and `PostgresMemoryStore` are exported from
`packages/memory/src/index.ts` and referenced **only** by `*.integration.test.ts` (`grep` over
`**/*.ts`). Migrations `0001`–`0008` create their tables, and `docs/DATA-MODEL.md` presents the entity
set as the data model (some rows are marked *not implemented*; `concept`, `requirement`, `arch_*`,
`impl_*`, `ver_*`, `ops_*`, `growth_*` are not). `apps/worker/src/research-path.ts` says so itself:
"the results live in the run's event log rather than the research tables".
→ Wire the pipelines to the stores, or mark the tables designed-only in the docs and drop the exports.

### SHOULD-HAVE

**S1 — A way to run the system.** There is no process, compose service or script that starts API +
worker + Postgres/Redis together; `docker-compose.yml` has only `postgres`, `redis` and `egress-proxy`.
`docs/ROADMAP.md:37-40` says the same. The tier-3 procedure in `docs/VERIFYING.md` is manual.

**S2 — The pre-registered held-out comparison of D.** `docs/adr/0016` status: "built and tested offline;
its held-out comparison is pre-registered and not run"; `docs/EVALUATION-BENCHMARK.md:1308`:
"**Results: not run.** No D run on H exists". This is the project's central empirical claim and it has
no measurement yet.

**S3 — Tier-3 evidence in this checkout.** 22 gated suites (Postgres/Redis) and 3 Docker-gated suites
did not run here. `pnpm verify:db` must be run against `docker compose up -d`; a green `pnpm verify`
without it is tier 2 only.

**S4 — Deploying a built product.** `docs/ROADMAP.md:205` and `docs/adr/0015-adopted-scope.md:47`: the
agent path builds and tests a product, but nothing builds an image from the run's workspace, so the
deployment subsystem can only deploy releases supplied by a caller.

**S5 — Semantic retrieval in production.** `MemoryGovernor.retrieve` → `buildRetrievalContext` ranks by
`relevanceOf` (lexical word overlap, `packages/memory/src/lessons.ts:88-105`); no embedder is called on
that path. The pgvector path (`memory`/`embedding` tables, HNSW index, `PostgresMemoryStore.search`) is
exercised only by integration tests, and the only embedder in the app is a declared placeholder
(`apps/orchestrator/src/embedder.ts:12-17`). `docs/MEMORY.md`/`docs/CACHING.md` should say "lexical" where
they imply vector recall.

**S6 — The other declared placeholders.** `packages/concepts/src/axes.ts:29-45` (13-axis scores from
TAM and string length), `packages/agent-runtime/src/orchestrator.ts:102` (`splitPlan` as "the planner"),
`apps/orchestrator/src/index.ts:97` (`echoWorker`). Each is labelled in code; none is labelled in the
README's "Delivered to date" table.

**S7 — The documented self-test count is wrong in two places.** The CLI reports **61** checks
(`node benchmark/dist/cli.js self-test`), `docs/EVALUATION-BENCHMARK.md:1468` says 61,
`docs/ROADMAP.md:113` says "a 28-check self-test", and `docs/VERIFYING.md:49` says "43 checks". Two of
three documents assert a checkable number the code contradicts, and `verify:docs` does not cover it.

### NICE-TO-HAVE

**N1** `GET /api/runs/:id/approvals` returns `200 {approvals: []}` for a run that does not exist
(`apps/api/src/app.ts:192-195`), while `/runs/:id` and `/runs/:id/events` return 404. The console shows
"no approvals" for a mistyped id instead of "no such run".
**N2** `docs/SYSTEM-RISKS.md:799` still heads R52 "· **blocker** ·" while line 810 records
"**Mitigated?** **Yes** (2026-10-03)". A reader skimming headings reads an open blocker.
**N3** `apps/worker/src/agent-path.ts`'s per-run path cache evicts in insertion order (no LRU) at 256
runs; an active run evicted mid-flight loses its plan on the fixed path (no artifact store is wired
there). Stated as "a lost session rather than a wrong one" in the comment — acceptable, but it is a
silent quality cliff at concurrency.

---

## 4. Bugs

No CRITICAL defect was found. Three HIGH, one MEDIUM, three LOW.

### HIGH

```
[HIGH][CERTAIN] packages/operations/src/remediation.ts:751-754 (+ packages/deployment/src/service.ts:102-107, :204)
What:  The alert-driven rollback can never obtain the approval it requires. The loop asks for an
       operation string no code raises, and the deployment service then asks for a second string no
       code raises either. Every deployment alert that reaches the rollback action ends `blocked`.
Code:  operations/src/remediation.ts:751
         const approval = await checker({
           runId,
           operations: [`rollback ${resource} for alert ${alert.rule}`],
         });
       deployment/src/service.ts:106
         return `${operation} ${target.service} to ${target.environment}`;
       deployment/src/service.ts:204
         if (decision.result === 'require_approval' && !approval.approved) {
Why:   `resource` is `run:<runId>` (remediation.ts:718), so the loop looks for
       "rollback run:run-1 for alert deployment.outcome". The only operations ever written to the
       `approval` table come from the deployment handler's `approvalOperation(...)`
       (deployment/src/handler.ts:98), i.e. "rollback <service> to <environment>". `coveringApproval`
       (`apps/worker/src/approval-covers.ts:20-31`) requires an exact string match, so:
         (1) the loop's own check always fails -> `blocked`;
         (2) if it were removed, `DeploymentService.approvalFor` looks for
             "rollback <service> to <environment>" on the same run, which nothing raised either, so
             the record still ends `blocked`.
       The integration test passes only because it inserts both strings by hand:
       apps/worker/src/remediation.integration.test.ts:180
         operations: [`rollback run:${runId} for alert deployment.outcome`, 'rollback web to staging'],
Fix:   Own the operation in one place. In `remediation-job.ts`'s rollback action, compute
       `approvalOperation('rollback', broken.target)` from the broken deployment's target and pass it
       to `checker` (or drop the loop's check entirely and let the service raise the approval through
       the durable handoff, as the deployment stage does). Then change the integration test to seed
       only the operation the deployment path actually raises.
```

```
[HIGH][CERTAIN] packages/verification/src/pipeline.ts:64-67 (+ :102-111, packages/implementation/src/pipeline.ts:56,145,
                packages/operations/src/pipeline.ts:6,68, packages/growth/src/pipeline.ts:21-32, packages/pipeline/src/pipeline.ts:66-95)
What:  Phases 3-8 are deterministic template generators whose gates are computed over the templates,
       so every gate passes for any input. `MasterPipeline` then reports `allGatesPassed: true`.
Code:  verification/src/pipeline.ts:64
         const testRuns: TestRun[] = testCases.map((testCase, index) => ({
           testCaseId: testCase.id,
           passed: true,
           durationMs: 5 + (index % 10),
         }));
       verification/src/pipeline.ts:106
         coverageMet: coverage >= coverageTarget,
       pipeline/src/pipeline.ts:95
         allGatesPassed: phasesCompleted === 8,
Why:   `requirementCoverage` counts only runs with `passed === true` (verification/src/pipeline.ts:28-38),
       and every generated run is passed:true, so coverage is always 1. `defects` is one hard-coded
       `medium`/`fixed` defect and every review is `pass`, so `noCriticalDefects`,
       `releaseReviewPassed` and `auditFindingsResolved` cannot be false. Phases 4/5/7/8 measure a
       literal (`implementation/src/pipeline.ts:56` builds the entire plan that :145 then checks;
       growth builds the trace links it verifies). Consequence: `MasterPipeline.run(...)` returns
       `gate.allGatesPassed: true` for phases 3-8 on any concept that survives phase 2 — a verification
       claim the code has not established, and exactly the "a check nobody can fail is not evidence"
       the repo's own methodology (docs/VERIFYING.md, M18) forbids.
Fix:   Keep the templates, but stop calling their checks gates. Rename the per-phase result to
       `templateChecks` and make `MasterPipeline` expose `templatesWellFormed` plus a separate
       `verified` that only a real generation/verification run can set. No behaviour change is needed
       to be honest; a report consumer is what must not read this as "verified".
```

```
[HIGH][CERTAIN] packages/runtime/src/executor.ts:136-153
What:  A stage policy decision of `require_approval` is recorded as `blocked` and the run ends
       `unresolved`; no approval is raised and no resume exists, so the action is silently dropped.
Code:      if (decision.result !== 'allow') {
             const status = decision.result === 'require_approval' ? 'blocked' : 'denied';
             stageSpan.setError(decision.reason);
             stageSpan.end();
             await this.deps.eventLog.append({
               actor: request.actor,
               type: `stage.${status}`,
               payload: { runId: request.runId, key: spec.key, reason: decision.reason },
             });
             stages.push({ ... status, ... });
             ok = false;
             break;
           }
Why:   `require_approval` is the policy's "ask a human" verdict (packages/policy/src/engine.ts:178-196:
       human-only mode, an irreversible action without confirmation, a sensitive action; and :246 for
       a budget with `overBudget: 'require_approval'`). The executor has no approval port, so the
       verdict becomes a dead end: the operator sees an `unresolved` run whose timeline says
       `stage.blocked`, the approvals inbox stays empty, and re-running is the only (unsafe) option.
       Only deployment escapes this, because `createDeploymentHandler`
       (packages/deployment/src/handler.ts:88-110) raises the approval itself before returning
       `unresolved`.
Fix:   Give `RunExecutorDeps` an optional `approvals` handoff (the same structural
       `ApprovalHandoff` the agent path uses) and, on `require_approval`, raise `[spec.action on
       spec.resource]`, wait, and continue the run on approval. Absent a handoff, refuse the stage at
       submission time (in `apps/api`'s `POST /api/runs`) rather than accepting a run that can only
       end unresolved.
```

### MEDIUM

```
[MEDIUM][CERTAIN] packages/verification/src/pipeline.ts:70-100 (and the same shape in operations/growth/architecture)
What:  The generated "evidence" is indistinguishable from real evidence in the artifacts: defects,
       fix candidates, audit findings and seven review verdicts are constants, and the audit's
       `status` is `index % 7 === 0 ? 'accepted' : 'resolved'`, never `open`.
Code:      const defects: Defect[] = [
             { id: 'defect-1', severity: 'medium', rootCause: 'missing input validation', status: 'fixed' },
           ];
           ...
           const reviews: Review[] = REVIEW_KINDS.map((kind) => ({
             id: `review:${kind}`, kind, verdict: 'pass', blockingIssues: [],
           }));
Why:   A `Phase6Result` is a plausible-looking verification report for a product nobody verified:
       `coverage` is 1, no defect is critical, every review passed, every audit finding is closed.
       Anything that stores or renders this artifact (a future phase-store writer, a report, an
       operator) would present fiction as an audit result. Today the only consumer is
       `MasterPipeline`, which is why this is MEDIUM rather than HIGH.
Fix:   Emit the templates with a `source: 'template'` marker on every record, and have the gate/result
       carry `evidence: 'none'`. Do not call the records `defects`/`reviews` until something produced
       them.
```

### LOW

```
[LOW][CERTAIN] apps/api/src/app.ts:192-195
What:  `GET /api/runs/:id/approvals` answers 200 with an empty list for a run id that does not exist.
Code:      app.get('/api/runs/:id/approvals', async (c) => {
             const approvals = await deps.approvals.listByRun(c.req.param('id'));
             return c.json({ approvals });
           });
Why:   Every sibling route checks `deps.runs.get(id)` first (`/runs/:id` at :177-181,
       `/runs/:id/events` at :183-190) and returns 404. A mistyped id on the run page shows
       "No approvals raised for this run" — an affirmative statement about a run the API knows nothing
       about — instead of "no such run".
Fix:   Look the run up first and return `404 {error:'run not found'}` when it is null.
```

```
[LOW][CERTAIN] apps/control-ui/src/pages/RunDetail.tsx:206-214 + apps/api/src/app.ts:313-347
What:  A run's approval list is fetched before the run is known to exist, so a 404 from the run query
       still issues two more requests; harmless, but it also means the "run not found" card is rendered
       while approvals/events are in flight.
Code:      const run = useQuery({ queryKey: ['run', runId], ... });
           const events = useQuery({ queryKey: ['run', runId, 'events'], ... });
           const approvals = useQuery({ queryKey: ['run', runId, 'approvals'], ... });
Why:   Not a correctness defect; a console against a slow API does three round trips to say "no such
       run". (Recorded because the fix for the previous item changes this path.)
Fix:   `enabled: run.data !== undefined` on the events/approvals queries.
```

```
[LOW][SUSPECTED] apps/worker/src/sandbox-owner.ts:33-57 (with packages/sandbox/src/docker-args.ts:100)
What:  On a platform without POSIX ids (Windows), `currentIdentity()` is `undefined`, so the container
       always runs as `65534:65534` while the workspace was created by the Windows user; every check
       that writes build output may fail with EACCES on a Docker Desktop bind mount.
Code:      export function currentIdentity(): ProcessIdentity | undefined {
             return typeof process.getuid === 'function' && typeof process.getgid === 'function'
               ? { uid: process.getuid(), gid: process.getgid() }
               : undefined;
           }
           ...
           const user = identity === undefined || identity.uid === 0 ? undefined : `${uid}:${gid}`;
Why:   A Windows bind mount is normally world-writable, so this may work by accident; on a mount with
       inherited ACLs it would not. The failure mode would be every `test` stage failing with EACCES
       while the coder's writes succeed — a confusing, environment-specific break.
Fix:   Confirm on Windows with `SANDBOX_DOCKER=1` and an agent-path run that writes a file in a check;
       if it fails, either pin `user` in configuration or mount an anonymous volume copied into
       `/workspace`. (This review could not run Docker, so it stays SUSPECTED.)
```

### Nits (not findings)

- `packages/policy/src/engine.ts`'s `canonical()` sorts only all-string arrays
  (`engine.ts:264-269`); `killSwitches` is an array of objects, so two engines with the same switches in
  a different order get different `policyHash` values even though they decide identically. The stated
  direction ("one hash ⇒ same decisions") still holds; the converse does not.
- `docs/SYSTEM-RISKS.md` §1.1 ("Corrections applied") still contains the *falsified* claims in its
  "Claim as first written" column; it is a correction log, but a grep for "no sink exists" hits it.

---

## 5. Coverage and confidence

### Read in full (this run)

- **Root/config**: `README.md`, `package.json`, `pnpm-workspace.yaml`, `turbo.json`,
  `tsconfig.base.json`, `eslint.config.js`, `docker-compose.yml`, `.env.example`, `.gitignore`,
  `.github/workflows/ci.yml`.
- **apps/api**: `app.ts`, `auth.ts`, `config.ts`, `ports.ts`, `main.ts`, `index.ts`.
- **apps/worker**: `main.ts`, `handlers.ts`, `index.ts`, `agent-path.ts`, `policy-decisions.ts`,
  `research-path.ts`, `adopted-scope.ts`, `approval-handoff.ts`, `artifact-file.ts`, `sandbox-owner.ts`,
  `kill-switches.ts`, `remediation-job.ts`, `reconcile-job.ts`, `maintenance.ts`, `processor.test.ts`.
- **apps/orchestrator**: `index.ts`, `main.ts`, `config.ts`, `gateway.ts`, `memory.ts`, `stages.ts`,
  `workers.ts`, `embedder.ts`.
- **apps/control-ui**: `App.tsx`, `api/client.ts`, `api/context.tsx`, `api/useEventStream.ts`,
  `orchestration.ts`, `usage.ts`, `components.tsx`, all 7 pages, `vite.config.ts`.
- **packages**: `shared-types`, `contracts`, `workflow` (`index`, `breaker`), `policy` (all 5 sources),
  `model-gateway` (gateway, types, pricing, transport, cache, budget, ledger, both adapters, sse,
  semantic-cache, vitest config), `memory` (migrations, index, event-log, governor, policy-decision-store,
  run-store, effect-ledger, approval-store, kill-switch-store, alert-store, chain, knowledge-store,
  regressions, lessons, pool, migrate, test-gate, lifecycle, retrieval, provenance-store,
  retrieval-cache, memory-store, lock, reconcile, deployment-store), `runtime` (executor, the whole
  2,772-line agent-path, types, workspace, sandbox-handler, artifacts, router, outcomes, profile,
  anomaly, effects, run-store, context/select), `sandbox` (runner, workspace, docker-args, paths, types,
  egress-proxy), `deployment` (service, docker-compose-provider, config, preflight, handler, verify,
  reconcile, retry, in-memory-store), `approvals` (gate, patterns, types), `observability` (scrub,
  alerts, trace, errors), `research` (web, model-extractor, pipeline, engineering),
  `agent-runtime` (mesh, orchestrator), `evaluation` (harness), `pipeline` (pipeline), and the phase
  pipelines `architecture`, `concepts` (axes+pipeline), `spec`, `implementation`, `verification`,
  `operations` (pipeline+remediation), `growth`.
- **benchmark**: `types.ts`, `configurations.ts`, `pass-budget.ts`, `cli.ts`, `metrics.ts`,
  `live-executor.ts` (lines 400–700 and the exported-symbol map; not the whole 1,800 lines), `package.json`.
- **scripts**: `verify-db.mjs`, `verify-docs.mjs`.
- **docs**: `ROADMAP.md` (full), `VERIFYING.md` (full), `adr/0016` (full), `SYSTEM-RISKS.md` (lines
  1–100, 790–849), `EVALUATION-BENCHMARK.md` (lines 1480–1559), plus grep across all of `docs/`.

### Read partially or not at all

- **Not read**: ~40 of `benchmark/src/*` (`corpus`, `manifest`, `split`, `freeze`, `checksums`,
  `runner`, `reporter`, `executors`, `self-test`, `training`, `learn`, `calibration`, `compare`,
  `discriminating`, `housekeeping`, `capstone`, `verify-live`, `outcomes`, `offline-route`,
  `acceptance-fixtures`, `lint`, `fixtures`, `hash`, `index`); `packages/memory`'s
  `adr-store`, `concept-store`, `spec-store`, `phase-store`, `research-store`, `evaluation-store`,
  `pii`, `types`; `packages/agent-runtime`'s `cards`, `tools`, `adversarial`, `verifier`,
  `model-backed`, `index`; `packages/evaluation`'s `prompts`, `calibration`, `types`, `index`;
  `packages/{research,spec,concepts,architecture,implementation,verification,operations,growth,
  deployment,approvals,observability,sandbox}/src/types.ts` and per-package `index.ts` barrels;
  every remaining `*.test.ts` except the two noted above; the bodies of `docs/ARCHITECTURE.md`,
  `AGENTS.md`, `AGENT-PROFILES.md`, `MEMORY.md`, `CACHING.md`, `API.md`, `DEPLOYMENT.md`,
  `DATA-MODEL.md`, `SECURITY-*.md`, `ARCHITECTURE-*.md`, `AGENTIC-MESH.md`, and ADRs `0001`–`0015`
  (read only by grep); all `benchmark/tasks/**`, `benchmark/heldout/**`, `benchmark/templates/**`
  (data, not code); `.bookres/` (not tracked).

### Checks not run

- `pnpm verify:db` and the Docker-gated suites — no Postgres/Redis/Docker daemon was started (read-only
  mandate). `pnpm test`, `SANDBOX_DOCKER=1 pnpm test:pkg @buildasaas/sandbox`, and
  `DEPLOYMENT_DOCKER=1 pnpm test:pkg @buildasaas/deployment` must be run to reach tier 3.
- `LIVE_MODEL=1 pnpm --filter @buildasaas/model-gateway test` (tier 4) — needs a real key/network.
- A live benchmark run (any configuration) and the pre-registered D-on-H comparison — needs the owner's
  confirmation, a budget and model ids; nothing was spent.
- `pnpm verify` as a single command (its parts were run separately).

### Confidence

- **High** for `apps/api`, `apps/worker`, `apps/orchestrator`, `packages/runtime`, `packages/policy`,
  `packages/memory` (core stores), `packages/workflow`, `packages/sandbox`, `packages/deployment`,
  `packages/model-gateway`, `apps/control-ui` — read in full or near-full, and exercised by commands.
- **Medium** for `benchmark` (entry points and metrics read; the executors/runner internals were not) and
  for the phase packages (the self-satisfying-gate finding is certain; other defects there may exist).
- **Low** for `packages/agent-runtime`'s adversarial/verifier internals, `packages/evaluation`'s
  calibration helpers, and the ~40 unread `benchmark/src` modules — no finding is claimed there.

---

## 6. Verdict

This is a **late-stage, unusually disciplined implementation of a control plane**, not a skeleton: the
event log, policy engine, idempotent stage effects, approvals inbox, Docker sandbox, guarded model
gateway, agent path with a bounded revision loop, research path with quote-verified extraction,
deployment lifecycle, operator console and a 61-check benchmark harness all exist, are wired to each
other, and pass build, typecheck, lint, the offline test suite, the docs gate and the live-wiring gate.
Its distinctive strength is epistemic hygiene — "unresolved" is a first-class state, a skip is not a
pass, trust is resolved rather than declared, and most claims in the docs carry a falsification
pointer. Its remaining distance is exactly where that hygiene has not yet reached: **the agentic mesh
is a library no process runs (B1)**, **`require_approval` has no human path outside deployment (B2/H3)**,
**the alert-driven rollback can never be approved (B3/H1)**, and **phases 3–8 report verified products
whose gates are computed over hard-coded templates (B4/H2)**. The next real milestone is not more
feature surface: it is a single end-to-end run of the built system — API, worker and Postgres/Redis
started together, one `product` run from research to an approved scope to a deployed, verified artifact
— which would force B1–B4 into the open and give the pre-registered D-on-held-out comparison (S2)
something real to measure.
