# Proposal-to-code traceability matrix

Generated: 2026-11-23. Branch `feat/semester-proposal-alignment`.
Sources: `proposal_course.docx` (submitted course proposal, authoritative), `proposal.docx` (supplement),
`docs/ROADMAP.md`, `docs/EVALUATION-BENCHMARK.md`, and the code itself.

Every row names the **real production caller** (the entry point that executes it in a running worker), the
implementing file(s), the tests that exercise the production path, and an honest outcome. The outcome
vocabulary is strict:

| Outcome | Means |
|---|---|
| **wired** | A running worker executes it through `RunExecutor` (or a scheduled job), with a test on the production path |
| **wired-gated** | as *wired*, and an environment/service gate decides whether it runs (Docker, Postgres, a provider) |
| **library-only** | implemented and unit-tested, but no production caller invokes it |
| **template-only** | a deterministic generator whose "gate" is computed over its own literals; never end-to-end |
| **mock** | a stand-in that must never be read as a real result |
| **missing** | no implementation |

A `template-only` or `library-only` row is **never** credited as end-to-end.

## The 11 stages

| # | Stage | Production caller | Implementation | Outcome | Tests on the production path | Gate can fail? |
|---|---|---|---|---|---|---|
| 1 | Research | `RESEARCH_PATH=1` → `apps/worker/src/research-path.ts` | `@buildasaas/research` (pipeline, web, search, extractor, query-planner, spec-draft, **engineering**) | **wired** | `apps/worker/src/research-path.test.ts` (31) + `research-path.integration.test.ts` (entry point → Postgres knowledge + adopted scope) | yes — policy refuse, quote-not-in-page, **admission refuses a stale/unresolvable citation**, **plan approval before collection**, `specify` approval |
| 2 | Opportunity | inside `phases` stage (`PHASE_PATH=1`) + research `score` | `@buildasaas/research` `buildOpportunities`, `scoreSignals` | **wired** (as part of research) / `phases` is **template-only** | research-path tests; `packages/pipeline` tests | research: yes (admission); `phases`: no |
| 3 | Concept | research `concept` stage (`RESEARCH_PATH=1`, **new**) between `score` and `specify` | `@buildasaas/concepts` `ConceptPipeline` | **wired** (research chain) / template-only (`phases`) | `research-path.test.ts` (generate/filter/score/select; the selected concept is in the approved brief) | the scaffold's own gate is reported; it verifies nothing |
| 4 | Specification | research `specify` stage (`RESEARCH_PATH=1`) — **real**; `phases` — template | `@buildasaas/research/spec-draft`, `@buildasaas/spec` | **wired-gated** (research specify) / template-only (phases) | research-path.test.ts (approval approve/deny/timeout); research-path.integration.test.ts (the `product-handoff` artifact is re-read from disk bound to the approved brief by digest) | **yes** — a denied scope fails the run |
| 5 | Architecture | inside `phases` (`PHASE_PATH=1`); **also** appended to the real approved specification (`specify`, `RESEARCH_PATH=1`) | `@buildasaas/architecture` | **wired** (specify handoff) / template-only (`phases`) | research-path tests (the approved brief carries the scaffold and its gate; the handoff artifact records the same requirement ids the scaffold is built over) | the scaffold's own gate is printed; it verifies nothing |
| 6 | Build | `AGENT_PATH_ROOT` → `apps/worker/src/agent-path.ts` (plan/code/test/review); adaptive by default | `@buildasaas/runtime` agent-path, `@buildasaas/sandbox`, `@buildasaas/agent-runtime` | **wired** | `agent-path.test.ts` (52), `agent-path.integration.test.ts` (Postgres-backed) | **yes** — checks, review independence, revision bound |
| 7 | Verify | agent-path `test` + `review`; `build-image` gated on a verification artifact | `@buildasaas/runtime`, `@buildasaas/deployment/build-handler` | **wired** (agent path) / template-only (`VerificationPipeline`) | runtime + deployment tests | **yes** — a skip is not a pass; no verification ⇒ no image |
| 8 | Deploy | `DEPLOYMENT_PROVIDER` → `packages/deployment/src/config.ts`, `packages/deployment/src/handler.ts` | `@buildasaas/deployment` service, verify, docker-compose provider | **wired-gated** (needs `DEPLOYMENT_PROVIDER` + a provider) | `deployment.integration.test.ts` (Postgres), `docker-compose.integration.test.ts` + `image-builder.integration.test.ts` (Docker) | **yes** — immutability, digest identity, health, approval, provenance |
| 9 | Operate | `DEPLOYMENT_PROVIDER` → `operate` stage (**new**) + `DEPLOYMENT_RECONCILE_JOB` + alert sink | `packages/deployment/src/operate-handler.ts` (**new**), `packages/deployment/src/reconcile.ts` | **wired-gated** (new) | `packages/deployment/src/operate-handler.test.ts` (5) | **yes** — unhealthy raises `deployment.outcome`; unknown is unresolved |
| 10 | Improve | `REMEDIATION_JOB` (`alerts.remediate`, every 5 min) + `MAINTENANCE_JOB` (daily) | `@buildasaas/operations/remediation`, `apps/worker/src/remediation-job.ts` | **wired** (job) | `remediation-job.test.ts` (10), `remediation.integration.test.ts` (Postgres) | **yes** — deny-by-default, breaker, kill switch, **repair verified from its run record** |
| 11 | Portfolio | `PORTFOLIO_PATH=1` → `portfolio` stage, registered by the worker | `apps/worker/src/portfolio-stage.ts`, `@buildasaas/growth` `buildTraceLinks` | **wired** — decides `expand`/`maintain` from the run's status and deployment records, records the backbone | `portfolio-stage.test.ts` (4) + `capstone-loop.integration.test.ts` (real Docker+Postgres) | **yes** — unresolved when no evidence is readable; no literal |

## Cross-cutting requirements

| Requirement | Real caller | Implementation | Outcome | Evidence |
|---|---|---|---|---|
| Research: human-approved scope **before** collection | `scope` (**new gate**) then `specify` | `research-path.ts` `scope` raises `research.plan` and stops on a denial, **before** `discover`/`collect`; `specify` separately gates adopting the brief | **wired** | research-path.test.ts (approve / deny / no-inbox) | **yes** — a denial fails the run before any web request |
| Research: real source discovery + fetch | `discover`, `collect` | search providers, `HttpSourceFetcher`, `PoliteFetcher` | **wired** | `search.test.ts` (33), `web.test.ts` (13) |
| Research: quote-level evidence | `normalize` | `model-extractor.ts` (quote must be verbatim) | **wired** | `model-extractor.test.ts` (3), research-path.test.ts |
| Research: **freshness / corroboration / dissent admission** | `score` (**new**) | `@buildasaas/research/engineering.ts` `admitFinding`, `reconcileDissent` | **wired** (was library-only) | `engineering.test.ts` (22) + research-path.test.ts (admission depth, stale refusal, promote) |
| Research: findings → knowledge, provenance | `score` | `MemoryGovernor.observe/promote/contradict` | **wired** (promote/contradict new) | research-path.test.ts |
| Products: opportunity/concept → spec → build traceability | research `specify` (**new** `product-handoff` artifact) + `phases` (template) | `apps/worker/src/research-path.ts`, `@buildasaas/runtime` `readArtifact` | **wired** (research chain) / template-only (`phases`) | research-path.test.ts + research-path.integration.test.ts (the chain re-read from disk: research run → ranked opportunities → concept → requirement ids → architecture, bound to the approved brief's digest) |
| Workforce: adaptive D is the default route | `AGENT_PATH_ROOT` → `loadAdaptive` (**new default**) | `packages/runtime/src/orchestration` | **wired** | `agent-path.test.ts` (loader default) |
| Workforce: planner/coder/tester/reviewer roles | agent path | runtime agent-path | **wired** | agent-path.test.ts (52) |
| Workforce: independence checked, no self-approval | `review` | runtime agent-path (`independent` false ⇒ fail) | **wired** | agent-path tests |
| Workforce: model budget accounting | gateway | `@buildasaas/model-gateway` | **wired** | gateway tests; live-pass ledger |
| Governance: deny-by-default + durable approvals | executor, deployment, remediation | `@buildasaas/policy`, `@buildasaas/approvals`, `approval-handoff.ts` | **wired** | policy tests, `executor.test.ts`, `approval-handoff.test.ts` |
| Deploy/Operate/Maintain: verified build → image → staging → health → incident → patch → reverify → approved redeploy | deploy + `build-image` + `operate` (**new**) + `REMEDIATION_JOB` + repair run redeploy (**new**) | deployment + remediation-job `repairStages` (**new**) | **wired-gated** — local Compose staging only; production deploy never attempted | deployment/operate/remediation tests; `release-acceptance.integration.test.ts` (source → real image build → staging → operate → incident → approval → fixed rebuild → reverify → redeploy → knowledge, one flow, real Docker+Postgres) |
| Memory: verified lesson saved, project-scoped retrieval, no leakage | agent-path `code` on acceptance (**new** `recordVerifiedLesson`); `MAINTENANCE_JOB`, `knowledge.retrieve` | `MemoryGovernor`, `retrieval.ts`, `agent-path.ts` | **wired** | `agent-path.test.ts` (a verified lesson is saved with `independently-verified` provenance, retrievable on the same project and not another); memory tests (retrieval is project-scoped, R62) |
| Documentation and UI: no stale overclaims | `pnpm verify:docs` | `docs/`, `README.md` | **wired** (gate can fail) | `scripts/verify-docs.mjs` |

## Benchmark / evaluation

| Requirement | Implementation | Outcome | Evidence |
|---|---|---|---|
| Versioned pre-registered protocol, mapped to the proposal's 6 categories | `benchmark/src/protocol.ts` (**new**), `protocol` CLI command | **wired** | `protocol.test.ts` (8); `node benchmark/dist/cli.js protocol` |
| C-revised = adaptive D, historical C/D preserved | `PROTOCOL_PROVENANCE`, `ARM_CONFIGURATION` | **wired** — a new label, never a rename of a recorded run | protocol.test.ts |
| Configurations A / B / C-revised + ablations | `resolveProtocolArm`, `configurations.ts` | **wired** | protocol.test.ts, configurations.test.ts (22) |
| Probe-freeze, split, checksums, contamination lock | `split.ts`, `checksums.ts`, `freeze.ts`, `training.ts` `assertNoTestFeedback` | **wired** | self-test; split/checksum/freeze/training tests |
| Private, model-independent scorer | `live-executor.ts` `score` seam (hidden suite in the acceptance image) | **wired-gated** (Docker) | `acceptance-image.integration.test.ts` (8) |
| The six metric families the proposal names | `metrics.ts`, `types.ts` | **wired** | metrics.test.ts |
| **First actual benchmark: A only, dev split, paid, scored** | `cli.ts run --config A --executor live` | **run** — see `benchmark/results/a-dev-2026-11-23/README.md` | results + transcripts + ledger |

## Capstone (verify → deploy → health → remediation)

| Requirement | Implementation | Outcome |
|---|---|---|
| One run expresses the whole loop | `capstoneStages` in `packages/contracts/src/index.ts` (**new**) | **wired** (stage names only; still policy-gated) |
| Deploy a verified image to local staging | `build-image` + `deploy` | **wired-gated** (needs Docker + `DEPLOYMENT_PROVIDER`) |
| Probe health, detect unhealthy | `operate` stage (**new**) | **wired-gated** |
| Diagnose and remediate with approval | `REMEDIATION_JOB` + repair redeploy (**new**) | **wired** (job) |
| Re-verify and approved redeploy | repair run's `test`/`review`/`deploy` | **wired-gated** |
| **One run: deploy → verify → operate → remediate → reverify** | `apps/worker/src/capstone-loop.integration.test.ts` (**new**) | **proven 1/1** against real Docker + real Postgres. Not included: a live model build (it deploys a pre-built image). |

If the environment blocks the live capstone (no Docker daemon, no provider), it is reported **NOT VERIFIED**
in the pass report rather than claimed complete.

## What remains honestly unfinished

- **All 11 stages have a real production caller in the live chain**: research (`scope`→`discover`→`collect`→
  `normalize`→`score`), opportunity (`score`), concept (`concept`), specification (`specify`), architecture
  (appended to the approved brief), build/verify (agent path), deploy, operate, improve (remediation),
  portfolio (`portfolio`). The separate `phases`/`phases-persist` generator still exists and is
  **template-only**; the live chain no longer depends on it. Concept, architecture and portfolio are
  deterministic scaffolds whose gates are reported, never counted as verification of an implementation.
- **What is not proven**: the live chain's model-backed steps are the research extraction/specification and
  the agent-path build; concept/architecture/portfolio are deterministic. The PDF-protocol production
  capstone drove a live model build through image → deploy → incident → model repair → independent
  review and raised the persisted human approval. The owner approved the redeploy on 2026-11-26
  (`owner@local`, `decidedBy: human`); the recorded resume completed the redeploy, health and lesson
  (`phase: completed`, `redeployed`, `healthyAfterRedeploy`, `lessonRetrieved`), with the initial pending
  state preserved. The same path is independently proven by the offline production run and the
  real-Docker resume test (`benchmark/src/capstone-live.integration.test.ts`, 2/2).
  The earlier 11-stage `capstone-loop` run deploys a pre-built image; it is separate evidence. Stated, not
  claimed beyond the recorded logs.
- **Research scope approval is now pre-collection**: `scope` raises `research.plan` and a denial fails the
  run before any search or fetch. `specify` separately gates adopting the drafted brief.
- **No hard-superiority claim for adaptive D.** The frozen S2 comparison reported criterion 2 NOT MET; that
  historical result stands and is not re-run or re-labelled here.
- **Embeddings** use the local model; the provider has no embeddings route.
