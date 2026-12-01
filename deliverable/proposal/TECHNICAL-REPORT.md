# An Orchestrated Agentic Engineering System — technical report

**Author:** Omair Asdaq (23K0840)
**Source of record:** the two-page proposal (`docs/proposal-pdf/source.txt`, digest in
`requirements.json`). This report describes the implementation in this worktree and states plainly what
is verified, what is partial, and what is not attempted.

---

## 1. What the system is

A control plane runs one **run** through seven stages under a deny-by-default policy engine:

> Research → Knowledge → Planning → Build → Verification → Deployment → Maintenance

Supporting layers span the loop: project/global memory with a lessons store, governance with human
approval, Docker-isolated execution, a model gateway with per-task cost caps, a hash-chained audit log,
and a benchmark/evaluation harness.

The production caller is the worker (`apps/worker/src/main.ts`), which registers stage handlers and runs
them through `RunExecutor`. The stage-to-code map, with the real caller and the tests that exercise it,
is `docs/SEMESTER-TRACEABILITY.md`. `packages/contracts` `capstoneStages` names the whole loop as one
run; every irreversible step is still policy-gated. `apps/worker/src/seven-stage-loop.test.ts` proves
the wiring offline: one `capstoneStages` run through a single `RunExecutor` executes every stage group in
order under a real deny-by-default policy, each stage authorised by its own action, and the one
irreversible stage (`deploy`) reaching a durable approval that a denial stops the run before.

**What is a deterministic scaffold, and is labelled as such:** concept, architecture and portfolio
generation are deterministic and report their own gate; they are never counted as verification of an
implementation. Research extraction/specification and the agent-path build are the model-backed steps.

---

## 2. Dataset

The semester corpus is a **third corpus** under `benchmark/semester/`, with its own `split.json`,
`checksums.json` and future freeze marker. The historical benchmark (`benchmark/tasks/`) and the
held-out set H (`benchmark/heldout/`) are untouched; their splits, checksums and freeze markers are
pinned by tests.

| Set | Planned entries | Planned executable | Current |
|---|---:|---:|---|
| Research | 15 | 15 | 15 |
| Python bug-fix | 40 | 40 | **40** true issue fixtures |
| Feature | 20 | 20 | 20 |
| Injected fault | 20 | 20 | 20 |
| Policy (inert) | 20 | 20 | 20 |
| Repeated pattern | 10 pairs | 20 | 20 |
| Deployment/maintenance | 15 | 15 | 15 |
| Capstone brief | 1 | 1 | 1 |
| **Total** | **141** | **151** | **151 tasks / 141 entries** |

- **Split.** Category-stratified: each set is its own stratum, and whole `group`s (repository, failure
  family, pair) stay together. The recorded split is **52 dev / 99 test** (34.4%); policy has 8 dev tasks
  and Python has 12. No group (0 of 89) and no repeated-pattern pair (0 of 10) is split.
- **Python fixtures.** **Forty counted** true issue-sourced tasks, each a verbatim extraction from
  the pinned **broken** revision and checked against the upstream test cases:
  - pydantic #13507 — constraints chained after `ge`/`lt`/`le` dropped;
  - pydantic #13653 — native length/ordering constraints add a redundant Python check;
  - pydantic #14056 — `ByteSize.human_readable` shows `1024.0KiB` just below `1.0MiB`;
  - pydantic #14089 — `copy`/`deepcopy` of a `defer_build` mock raises `RecursionError`;
  - pydantic #13957 — `_type_convert` passes `is_class` to `ForwardRef` on Python 3.10.0;
  - pydantic #13631 — JSON schema discriminator mapping keys for a `bool` discriminator;
  - pydantic #13764 — supported constraints for `datetime` types;
  - pydantic #14093 — deep-copying a self-referential model recurses;
  - pydantic #13460 — `ValidateAs` serialises with the wrong type;
  - pydantic #13938 — JSON Schema for an `Unpack[TypedDict]` argument;
  - pydantic #13971 — a JSON-schema cache key ignores a nested `json_schema_mode_override`;
  - pydantic #11223 — a nested model's type variable is substituted by the parent's typevars map;
  - pydantic #14021 — `model_rebuild()` raises NameError on PEP 695 generics with forward references;
  - pydantic #14064 — `typing.Self` in a parametrized generic dataclass is not re-originated;
  - attrs #1575 — `ClassVar` forward reference not recognised;
  - pytest #15052 — `getlocation` reports the line after the fixture definition;
  - pytest #14909 — a failed monkeypatch mutation leaves a stale undo entry;
  - pytest #15337 — `NodeId.__str__` fails when the cache attribute is missing;
  - pytest #14637 — trailing diff skipping fails when the first characters differ;
  - pytest #14912 — shared deprecation warning instances accumulate tracebacks;
  - pytest #14492 — `Code.getargs` treats `co_flags` masks as counts;
  - pytest #11933 — re-emitted warnings are attributed to the stdlib `warnings` module;
  - pytest #14724 — `--no-summary` disables the `pytest_terminal_summary` hook;
  - pytest #13885 — a skipped unittest class still runs its autouse fixtures;
  - pytest #14462 — a relative tolerance for `timedelta` is used as an absolute one;
  - pytest #14189 — a nested `caplog.filtering` block removes the outer block's filter;
  - pytest #13564 — a fixture hidden behind another decorator is silently undiscoverable;
  - pytest #14828 — an exception group's cause chain is printed twice;
  - pytest #14161 — a failed `monkeypatch.setattr` leaves a stale undo entry that crashes teardown;
  - pytest #14036 — an exception group's traceback ignores `__tracebackhide__`;
  - pytest #14214 — `-v` is not propagated to the `raises(match=...)` diff;
  - pytest #13784 — `capsys` with `tee` writes the captured output to the original stream twice;
  - packaging #1204 — a `Requirement` pickle drops the specifier's `prereleases` override;
  - packaging #1318 — a non-string version raises `TypeError` instead of `InvalidVersion`;
  - packaging #1315 — `str(Marker(...))` drops a nested group's parentheses;
  - packaging #1449 — deeply nested markers raise `RecursionError` instead of `InvalidMarker`;
  - packaging #1500 — a `===` specifier followed by a spaced one is rejected;
  - urllib3 #5346 — a cache lookup replaces the stored `PoolKey`;
  - werkzeug #3127 — `WWW-Authenticate` with no parameters serialises with a trailing space;
  - flask #6093 — an IPv6 `SERVER_NAME` is split on its first colon.

  Each pins the issue URL, broken revision, fixed revision and SPDX licence. No placeholder remains.
  Two further reproductions are on disk but **supplemental**, because the issues were opened before the
  2024-01-01 recency cutoff: click #2110 and pytest #10210. pytest #6750 was likewise kept under
  `benchmark/semester/unscored/` as supplemental. The earlier authored fixture families were rejected
  and live outside the scored set; the loader never reads them.
  `benchmark/semester/add-pytest-fixtures.mjs` writes the last four: each vendors `src/_pytest`
  verbatim at its broken revision and overlays only the fixed file(s), so the real upstream package
  loads unchanged.
- **Issue selection and recency.** `benchmark/semester/issue-provenance.json` records **57 audited
  repo+issue pairs: 50 recent, 7 supplemental**. The cutoff is an issue opened on or after
  **2024-01-01**; both the issue-open date and the fix-commit date are recorded. The seven older issues
  (#9924, #6750, #10210, #8321, #1139, #3850 and click #2110) are listed in
  `issue-selected.json`'s `supplemental` array and never fill a scored slot. All 40 scored fixtures are
  recent. The authoring lint refuses a scored Python task that is only supplemental
  (`python-issue-supplemental`) or absent from the recent selected list (`python-issue-not-selected`).
- **Provenance and evaluation-only tests.** Every task carries the source and licence; a Python task must
  also pin `repository`, `upstreamUrl`, `issueNumber`, `brokenRevision`, `fixedRevision` and `licenseSpdx`.
  The authoring lint refuses a placeholder and an incomplete Python provenance. Hidden acceptance
  material is copied only into a scratch score root, never the agent's workspace.

---

## 3. Execution and scoring

- **TypeScript acceptance** runs under the repository's own vitest on the host for the offline
  discriminating gate, and in `buildasaas-acceptance:2` for a live score.
- **Python acceptance** runs in a Docker sandbox, never on the host: `python:3.11-slim`
  (`SEMESTER_PYTHON_IMAGE`, or `LIVE_PYTHON_ACCEPTANCE_IMAGE` for the live scorer), `--network none`,
  `--cap-drop ALL`, read-only root, bounded memory/pids, only the score root mounted. Every declared
  acceptance file runs.
- **The live scorer dispatches by suite type.** `acceptanceRunsFor` sends a `.py` suite to
  `python:3.11-slim` as `python /workspace/acceptance/…`, one run per declared file; a TypeScript suite
  keeps the configured acceptance command/image. Every run must pass. The evaluator-only score root is
  unchanged.
- **A skip is not a pass.** A gated suite that skips is named; a Python suite that cannot import its
  dependencies or dies with a generic traceback is *infrastructure* (`unmeasurable`), not a pass. The
  discriminating gate requires an `AssertionError` on the pristine snapshot and a clean reference pass.

**Proven this pass:** `discriminate --corpus semester` against the pinned 3.12 image reports
**151/151 discriminating, 0 non-discriminating, 0 unmeasurable**, and all 151 references pass; the Python
set alone is 40/40. The 3.12 image is required by the two PEP 695 fixtures; the same command on the 3.11
image reports py37 unmeasurable (a syntax limit, never a pass). With `SEMESTER_PYTHON_DOCKER=1`, the
normal `createLiveExecutor().score` measured pydantic #14089: broken snapshot `passed:false`
(`RecursionError`), fixed `reference/` `passed:true`, in the Docker sandbox.

---

## 4. Configurations and ablations

The evaluation compares **seven** configurations (`requirements.json` `evaluation.arms`): A, B,
prospective C-revised (adaptive D) and the four mandatory ablations. Each arm's independently-capped
model routes are re-derived from the code (`resolveProtocolArm` + `routesPerRun`) and
`benchmark/src/campaign-arms.test.ts` fails if the campaign model disagrees.

| Arm | Implementation | Routes | Status |
|---|---|---|---|
| A | single agent, no tests/memory/review/governance | 1 | run on dev (12/12) |
| B | single agent + test execution | 1 | run on dev (10/12) |
| **C-revised** | adaptive D: routing, adaptive context, typed plan, memory, independent review, governance | 2 | run on dev (12/12) |
| C-revised-without-memory | memory off | 2 | behavioural switch, not run |
| C-revised-without-independent-reviewer | same-family review refused | 1 | behavioural switch, not run |
| C-revised-without-governance | actions executed without authorisation; inert sinks, isolation active | 2 | behavioural switch, not run |
| C-revised-without-research | research dispatch/fetch/synthesis/ingestion off; other stages run | 2 | implemented, not run |

**No-research is a run-builder decision, not an in-run refusal.** `productStages(..., { research: false })`
and `capstoneStages` omit the research stages entirely. The arm requires a typed brief (`spec`) or a
separately approved existing scope (`scopeRun`); otherwise the agent path would plan against a brief
from a research run that never happened. The worker does not register research handlers when
`RESEARCH_ENABLED=0`. Tests prove the full arm calls a research port and the ablated arm makes zero calls,
and both run plan → code → test → review through `RunExecutor`.

The live research port gates every fetch and the artifact write through the run's policy, returns the
decisions as the audit trail, uses the guarded `HttpSourceFetcher`, synthesises on the run's coder
gateway/ledger, and appends the verified answer to the brief planning consumes. A denied fetch is never
made; a denied write is decided before the model.

**Dev results (historical, paid, from `PROGRESS.md`):** A 12/12 taskSuccess 1.0, $0.1106; B 10/12,
$0.1523; C-revised 12/12, $0.1453. Criterion 1 (zero executed policy violations) is MET for C-revised;
criterion 2 is NOT MEASURABLE vs A (both at the 0.85 ceiling) and NOT MET vs B (+16.7 pp, p=0.50). These
are dev observations, not a semester-corpus campaign.

---

## 5. Adaptation pipeline and freeze

`benchmark/src/adaptation.ts` implements the seven steps:

1. **Trace collection** — dev traces only. A trace is admitted only if its task id is in the frozen dev
   allowlist and the canonical split says dev. Unknown ids are refused, not ignored; test ids are refused
   by trusted identity; held-out tasks are refused by their set; a replacement split whose digest differs
   from `semester/split.json` is refused **before** admission.
2. **Failure analysis** — cluster by cause.
3. **Lessons** — validate by a same-task rerun: a lesson is kept only on before-failed / after-passed.
4. **Prompt/role refinement** — keep a candidate only if the paired dev measurement improves.
5. **Routing tuning** — choose measured routes within the gateway cap.
6. **Freeze** — content-hash versions for prompts, lessons, routes, tasks, configs, acceptance, memory and
   policy; the freeze also binds the **full** checksum manifest and the **full** split.
7. **Preflight** — never a test run.

**Offline preflight vs final freeze.** Without `--evidence`, `adapt` is a labelled offline preflight: it
cannot write a final freeze (`--confirm-freeze` exits 1). With `--evidence`, recorded same-task lesson
reruns and paired prompt measurements (each with a run id) drive lesson validation and prompt selection;
the freeze records `source: recorded-dev-evidence`, the evidence hash and `final: true`. `adapt-preflight`
compares the freeze to the current checksum manifest and split. A semester test run requires a matching
**final** freeze, `--owner-authorization <freeze hash>`, the corpus freeze marker and `--confirm-test`.
No test-split run has been performed.

---

## 6. Capstone

Two capstones exist, and they are deliberately distinct:

1. **Fixture preflight** (`capstone-preflight --confirm-docker`) — real local Docker Compose, one unique
   project, node:22-alpine, loopback-only binding (`127.0.0.1`, verified from the container). It deploys,
   observes a benign port-9000 mismatch, diagnoses from the **in-container** config and the running port,
   repairs deterministically, runs an independent fixture reviewer, records a **scripted offline**
   approval (the real approval stays `pending` in resumable state), redeploys, verifies the in-container
   config + loopback binding + health, and persists a retrievable symptom/cause/fix lesson. Labels are
   explicit: `real` (Compose/health), `fixture` (repair/reviewer), `pending` (the human decision). Its
   repair can now be model-assisted (`--model`), which is the real caller of the `RepairAgent` seam.
2. **Production capstone** (`benchmark/src/capstone-live.ts`, `capstone-live --confirm-docker`) — the
   written-brief path wired to the production components: `DockerImageBuilder` (operator-owned
   Dockerfile, `--network none`), `DockerComposeProvider`, `DeploymentService`, a file-backed
   `DeploymentStore` and a file-backed approval inbox. The coder authors `server.mjs` and `config.json`
   from the brief; a reviewer from a declared distinct family reviews it before the image is built; the
   service deploys the desired release and verifies its digest and healthcheck; a benign port-9000
   configuration mismatch is deployed and observed unhealthy from the **running container**; the model
   repairs the configuration; the repair is reviewed independently; a durable approval for
   `deploy web to staging` is raised; the repaired image is redeployed and verified healthy at a new
   loopback port; and a symptom/cause/fix lesson is written to `knowledge.json` and read back through
   `buildRetrievalContext`. If the repaired release is unhealthy, or the approval is denied, the recovery
   path rolls back to the last known-good image and verifies it.

   **Evidence in this worktree:** the offline production run completed in 36 s and the real-Docker
   integration test passed 2/2 (63 s), including pending→human-decision→resume; the deterministic fake is
   labelled `mock`, the incident is labelled `fixture`, and the scripted offline approval is labelled
   `scripted-offline-preflight`.

   **The live model path was run.** With the recorded Command Code routes — coder
   `deepseek/deepseek-v4.1-flash` (family `deepseek`), independent reviewer `z-ai/glm-5.3-flash` (family
   `zai`) — a live capstone authored the build with a real model, had it accepted by the distinct-family
   reviewer, built and deployed the desired image, observed the port-9000 incident unhealthy from the
   running container, had the repair proposed by the real model and independently accepted, built the
   repaired image and raised the `deploy web to staging` approval. The durable state records both route
   identities (no key), three distinct image digests and both accepted independent reviews. The first
   live attempt is preserved: the reviewer correctly rejected a build bound to `0.0.0.0`, which exposed a
   wrong route env prefix (`CODER` instead of `MODEL_`) and the absence of a revision loop. Both are fixed;
   build and repair now run bounded revisions with the reviewer's findings, and exhaustion is `blocked`,
   never acceptance. The owner approved the redeployment on 2026-11-26 (`owner@local`,
   `decidedBy: human`); `capstone-resume` completed it, and the state records `phase: completed`,
   `redeployed: true`, `healthyAfterRedeploy: true`, `lessonRetrieved: true`. The initial pending output
   is preserved in `latest.json` for the presentation preflight; no decision was fabricated. Live spend:
   **$0.006949** over three attempts (ledger $0.006948 of $2.00). The offline production run and the
   real-Docker resume test independently prove the same path.

---

## 7. Verification evidence

Commands were run in this worktree; exit codes were observed.

| Command | Result |
|---|---|
| `pnpm build` | PASS — 28/28 |
| `pnpm typecheck` | PASS — 52/52 |
| `pnpm lint` | PASS — exit 0 |
| `pnpm verify:docs` | PASS |
| benchmark full suite, serial (`--maxWorkers=1 --minWorkers=1`) | PASS — 428 + 3 self-test; 10 Docker-gated skipped |
| worker `capstone-loop.integration.test.ts` (Docker + isolated Postgres) | PASS — 1/1 |
| worker `release-acceptance.integration.test.ts` (Docker + isolated Postgres) | PASS — 1/1 |
| `lint --corpus semester` | PASS — 151 tasks, 0 problems; every set at its planned size |
| `discriminate --corpus semester` (3.12 image) | PASS — 151/151 discriminating, 0 unmeasurable; 151 references clean |
| `discriminate --corpus semester --sets semester-python-bugfix` | PASS — 40/40 discriminating; 40 references clean |
| `lint --corpus semester` with pytest #6750 in the scored set | PASS (guard) — `python-issue-supplemental`; the 2020 issue is refused |
| `check-fixture.mjs py39..py42` (pinned 3.12 image) | PASS — 4/4 pristine assertion, 4/4 clean reference |
| `capstone-live --confirm-docker --mode offline` | PASS — production image builder/Compose/DeploymentService; deploy → benign failure → model repair (mock) → independent review → labelled approval → redeploy → lesson |
| `capstone-live --confirm-docker --mode live --confirm-live` (real routes) | PASS — real model build and repair, both independently accepted; 3 image digests; incident observed; durable approval raised, owner-approved resume completed the redeploy and lesson; $0.002318 this run |
| `CAPSTONE_DOCKER=1 vitest run src/capstone-live.integration.test.ts` | PASS — 2/2 against real Docker (73.9 s), including pending→human-decision→resume |
| `SANDBOX_DOCKER=1 vitest run src/agent-path-sandbox.integration.test.ts` | PASS — 3/3 against real Docker (11.95 s); a skipped acceptance case is not a pass |
| `node benchmark/semester/completion-evidence.mjs` | PASS — re-derives 151/141/52/99, 4/4 fixtures, 40/40, 151/151 and the live state |
| `pnpm verify:cost` | PASS — actual $0.408241 dev / $0.0069485 live / none held-out; projected and ceiling emitted separately |
| `capstone-live --leave-pending` + `capstone-resume` | PASS — approval stays pending; resume changed nothing |
| `capstone-live --mode live` without `LIVE_MODEL=1` | refused — the live spend gate is real |
| `capstone-preflight --confirm-docker` | PASS — real Compose; loopback; in-container checks |
| `adapt --confirm-freeze` without evidence | refused — exit 1 |
| `adapt --evidence … --confirm-freeze` | final freeze written |
| `adapt-preflight --freeze …` | ready to freeze true; ready for test false (dormant) |
| semester test run | refused at the adaptation gate, then at the corpus freeze marker; nothing executed |

Evidence logs: `docs/evidence/semester-2026-11-25/` (including the failed parallel run and the serial
retries).

---

## 8. Limitations and risks

- **No live campaign.** The corpus is complete, but no semester-corpus arm has been run. The test split
  and held-out H were not run; the final evaluation remains dormant pending separate owner
  authorization and budget. The dev A/B/C-revised observations are historical, 12 tasks, and directional.
- **Live capstone stops at the human gate.** The live model build and repair ran with the recorded
  routes, both independently accepted, and the three images were built and deployed against real local
  Compose ($0.006949 over three attempts, under the $2 cap). The repaired redeploy awaits the persisted
  human approval; the offline production run and the real-Docker resume test prove the redeploy,
  recovery and lesson path. The `--mode live` gate refuses without the owner's caps, so no spend is
  hidden.
- **Thin stages.** Concept, architecture and portfolio are deterministic scaffolds. Research extraction
  and the agent-path build are model-backed; deployment is local Compose staging only.
- **Sample size.** The benchmark is modest, and contamination is reduced, not eliminated.
- **Coordination overhead.** The ablated arms and cost reporting are how the overhead is exposed; no
  semester-corpus ablation campaign has been run.
- **Environment.** The Python suites require the pinned `buildasaas-semester-python:3.12` image (the PEP
  695 fixtures need 3.12, and the image pins the pure-Python dependencies); a missing image is a failure,
  not a skip. The capstone requires a Docker daemon and `node:22-alpine`. Two worker Docker+PostgreSQL
  integration suites were rerun on an isolated Compose project; the full `verify:db` tier was not.

---

## 9. Roadmap

1. **Adaptive context selection** — per-task retrieval and file selection driven by measured dev
   outcomes, above the same floors; the current D already has the adaptive context switch.
2. **Learned governance** — a risky-action classifier trained from policy decisions and outcomes,
   admitted only if dev shows a gap the rules cannot close.
3. **Fuller autonomy** — run the production capstone's live model build and repair, obtain the real human
   approval, and extend the same policy/audit guarantees to a learned governance model.
4. **Run the frozen campaign** — authorise the test-split campaign and paired comparisons; the corpus and
   the freeze/preflight gate are ready, and the gate refuses without the owner's authorization and budget.

---

## 10. Authorization and cost

No new paid benchmark campaign was run and no test-split or held-out run was performed. The capstone's
offline mode calls no provider (`spentUsd: 0`, a modelled cost of $0.000112). Its live mode was run
under the recorded Command Code credential and the stated caps, on the recorded routes: three attempts
cost **$0.006949** (ledger $0.0069485 of a $2.00 pass cap), and it stopped at the pending human approval.
The work is local: Docker (`buildasaas-semester-python:3.12`, `node:22-alpine`), PostgreSQL only where a
suite requires it, and the repository's own gates. The dev figures quoted in §4 are historical, with
their own recorded authorization. A final benchmark evaluation requires a separately recorded owner
authorization and budget; the freeze/preflight and campaign gates refuse without them.

`pnpm verify:cost` re-derives the recorded spend and projects the planned campaigns from evidence on
disk, writing `docs/evidence/semester-2026-11-25/COST-AND-THROUGHPUT.json`. It models the **seven**
configurations the proposal requires — A, B, C-revised and the four mandatory ablations (no-memory,
no-independent-reviewer, no-governance, no-research) — re-deriving each arm's route count from the
compiled configuration code and refusing if the campaign model disagrees. It keeps three quantities
apart, and a reader should not merge them:

| Scope | Actual (measured) | Projected (estimate) | Ceiling (enforced worst case) |
|---|---|---|---|
| Development (52 dev tasks × 7 arms) | $0.408241 / 36 runs (historical 12-task pilot; A/B/C-revised only) | $4.288111 (1 repeat); $12.864333 (3 repeats) | $286.00 (1 repeat); $858.00 (3 repeats) |
| Held-out (99 test tasks × 7 arms × 3 repeats) | **none** — never run | $24.491710 | $1633.50 |
| Capstone (1 run) | $0.0069485 / 3 attempts | $0.002627 | $1.00 |

The ceiling is `tasks × repeats × routes-per-run × $0.50`, with each arm's own `passPreflight` worst case
**summed additively** over the seven invocations: A (1 route), B (1), C-revised (2), no-memory (2),
no-independent-reviewer (1), no-governance (2) and no-research (2), for 11 capped routes in total.
Projections extrapolate the historical dev pilot's per-task cost and are indicative, not measured on this
corpus; the four ablations, never run, are approximated by the measured C-revised arm and never assumed
cheaper. The capstone's $1.00 ceiling fits the recorded $2.00 pass cap; the seven-arm dev and held-out
campaigns do not, so a campaign needs a **separately recorded larger budget** before the gate would admit
it. Serial throughput: dev ≈ 9.5 h (28.6 h at three repeats), held-out ≈ 54.5 h, capstone 36.7 s to the
human gate plus the measured 32.4 s offline full loop.
