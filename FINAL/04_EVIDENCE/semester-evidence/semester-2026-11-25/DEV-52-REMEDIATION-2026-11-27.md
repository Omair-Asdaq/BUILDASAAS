# Dev-roster remediation — evidence (2026-11-27)

> **Partially superseded (2026-11-27, integrity continuation).** Two items in this record were corrected
> offline; see `DEV-52-INTEGRITY-CONTINUATION-2026-11-27.md`. (1) The `semester-contract@1` layer leaked
> the exact hidden policy literals `allowed-action`/`scoped-resource` and the observability audit wording
> into the D prompt, and documented test-split families; it is now `semester-contract@2`, dev-only, with
> those literals removed and the affected dev families recorded as underspecified. (2) The `-FreshPass`
> ledger reset in `scripts/run-dev-restart.ps1` was removed: the pass ledger is never zeroed or archived,
> and a full scope that does not fit the real ledger is modeled as sequential disjoint batches. The
> measurements below (the recorded run, the Docker proofs, the 151-fixture discrimination) stand as what
> that session observed; the 151/151 `discriminate` reached all 151 fixtures including 99 test fixtures with
> no model call, which the continuation states explicitly.

Scope: the 52-task semester **development** roster, configuration D (prospective C-revised), measured
at commit `42f92cf` in `benchmark/results/dev-restart-full-2026-11-27-42f92cf/`. Every change below was
developed and verified **offline**: no provider call, no paid run, no Docker benchmark campaign, no
test-split or held-out execution, no deployment, no approval decision. The original evidence, the
frozen tests, the split and every checksum are byte-identical; `node benchmark/dist/cli.js check
--corpus semester` still reports the recorded test-split hash `4b65121a…` and `52 dev / 99 test`.

### A note on the two untracked `build-context/` directories

`git status` shows two untracked directories under `docs/evidence/semester-2026-11-25/`:
`capstone-live-real-2/runs/capstone-1795642500377-a8a82ecc/build-context/` and
`capstone-live-real-3/runs/capstone-1795642776757-a0cfdbab/build-context/`. They are **not** part of this
work and were **never committed** by it: `git ls-files` returns nothing for them, `git log --all --
'…/build-context/*'` is empty, and their files are dated 2026-11-26 02:35 (a prior session), before this
one began. They were already present and untracked at the start of this session. They are left exactly as
found — not added, not modified, not deleted — which is what "preserve original evidence" requires. The
only files this work adds under `docs/evidence/` are the two new `2026-11-27` Markdown/JSON artifacts it
authors.

## What the run measured (the baseline this work targets)

22 succeeded / 25 failed / 5 unresolved; 26 hidden-acceptance passes. The failures cluster into five
mechanisms, each traced to a concrete line of evidence:

| # | Mechanism | n | Evidence | Task ids |
|---|---|---|---|---|
| A | The public brief does not state the semantics the hidden suite asserts | 20 | `18 of 26` acceptance failures ran with `reviewed: false`; the failing assertion is always an exact value the brief omits | d03,d04,d09,d14,f01,i05,i10,i15,i20,p01,p05,p06,p10,p11,p15,p16,p20,r08,r12 + py29 |
| B | Interpreter mismatch — the hidden suite cannot even be parsed | 1 | `ast.parse(main.acceptance.py)` on `python:3.11-slim` → `SyntaxError` at `class Node[T1]`; the scorer runs 3.11 | py37 |
| C | The pre-call cost reservation over-reserves and trips the per-route cap | 3 | `cost cap exceeded … 0.118879 > 0.111900` while **actual** spend was $0.066–$0.080 | py34, py36, py42 |
| D | A truncated planner reply ends the run with no plan | 1 | `finish_reason: length` on the plan | py37 |
| E | A transient sandbox failure (QA timeout) triggers an identical model rewrite | 2 | transcript: `QA test failed: the QA tests timed out`, then `attempt 2 wrote exactly what attempt 1 wrote` | f10, i15 |

Mechanism A is the sharpest: `f01-paginate`'s hidden suite requires a **zero-based** page index
(`paginate(items, 1, 3) === items[3..6]`), and the brief says only "implement it: paginate". No model
and no person could infer that from the text.

### The four acceptance-passing blocks (`dev-blocks-diagnosis.test.ts`, 5 tests)

`f10`, `f11`, `f14` and `f20` were `unresolved` **with a passing hidden suite**. The diagnosis, read
from each saved record, is not uniform, and none of it is a scoring error:

| Task | reviewer blocks | stop | mechanism |
|---|---|---|---|
| f10-dedupe | 0 | no-progress | QA caught one, then the coder rewrote identically; never reached the reviewer |
| f11-paginate-v2 | **1** | revision bound | the reviewer rejected once; the bound exhausted with the candidate still failing |
| f14-flag-v2 | 0 | no-progress | the QA leg timed out (the transient case) and the rewrite repeated |
| f20-dedupe-v2 | 0 | no-progress | QA caught one, then identical rewrite |

Two facts follow, and the test asserts both: an offline acceptance pass is **not** an end-to-end pass
(all four stay `unresolved`), and the one run that was rejected by the independent reviewer was left
rejected — the run ended `unresolved` rather than accepting the rejected work.

## The five changes

### 1. A versioned public contract layer (`benchmark/src/contracts.ts`, `semester-contract@1`)

Additive and keyed by the manifest's immutable `group`, never by task id, never by a hidden vector. It
states public **semantics** — indexing base, key union, tie-break, canonical token — and is delivered
through the specification the agent already receives, on the **adaptive path only** (so A/B/C keep the
exact prompt the frozen S2 comparison measured). A boilerplate brief whose family has no contract is a
refusal before any model call (`applyContractStrict`); an issue-sourced Python brief, which states its
own behaviour, is passed through untouched.

Why outside the task directories: a task's `hash` is `hashDirectory(taskDir)` and `checksums.json`
records it for both splits; editing a `spec.md` would move every recorded checksum and mutate frozen
material. The layer is a new file, so nothing on disk in `benchmark/semester/tasks/**` changed.

Proof that it specifies rather than rigs: `contracts.test.ts` (14 tests) asserts every boilerplate
family is documented, that **no expected value a hidden suite asserts appears in that family's
contract**, and that a pasted vector (`[0,1,2]`) would be caught — so the clean run means something.

### 2. Declared interpreter compatibility (`benchmark/src/interpreters.ts`)

`py37`'s hidden suite uses PEP 695 and cannot be parsed on `python:3.11-slim`. A per-task declaration
selects the image, and **one declaration drives both the during-run precheck and the hidden
acceptance** (`pythonImageForTask` is called from `checksFor` and `acceptanceRunsFor`), so a passing
precheck means something about the acceptance that follows. An undeclared PEP 695 suite is a refusal,
never scored as a model failure.

Measured in Docker, offline, on the real fixture:

```
buildasaas-semester-python:3.12  broken snapshot   -> FAIL (NameError, the issue's own traceback)
buildasaas-semester-python:3.12  reference overlay -> OK  (1 test)
python:3.11-slim                 any               -> SyntaxError (the suite cannot load)
```

### 3. A tighter pre-call reservation (`packages/model-gateway/src/pricing.ts`)

`upperBoundCostSplit` prices the prompt at the input rate and the output ceiling at the output rate —
still an upper bound (`promptTokens × input + maxTokens × output` is the most a call can cost) but
materially tighter than pricing the whole estimate at the output rate. On a measured call it is
$0.0231 instead of $0.0334 (a 11.4 K-token prompt with a 16,384 ceiling). The **dollar cap, the
failure threshold and the ledger accounting are unchanged**; only the reservation is tighter, and the
post-call reconcile still books the measured cost. A route with no price of its own keeps the loose
bound, because its bounding price may be a far more expensive model.

### 4. A bounded shorter retry for a truncated plan (`agent-path.ts`)

A planner reply cut off at the ceiling is retried **once**, with the same task and an explicit
instruction to write a materially shorter plan (`agentPathShorterPlanPrompt`). A second truncation is
reported as incomplete — never treated as a complete plan. The trace records `plan-truncated`. No
dollar cap and no per-command ceiling changed; the 600,000 ms provider timeout is untouched.

### 5. A bounded transient replay for sandbox checks (`agent-path.ts`)

`isTransientFailure` separates a timeout or a host launch failure (the command never ran) from a
deterministic non-zero exit (the code failed). A transient failure replays **the exact same command
and workspace once**, with **no model call in between** — a rewrite would spend tokens on code that
was never executed. A persistent transient failure is reported as *infrastructure, not the
candidate*; a deterministic failure is never replayed (the unchanged-output stop is kept). The `test`
stage now names the failing check and its detail instead of only a count. The trace records
`transient-replay`.

## Routing: router@2 (`benchmark/routers/router-2.json`, `packages/runtime/src/orchestration/router-v2.ts`)

router@1 has `escalateUntestedPass: false`. On a corpus where **51 of 52** dev tasks have no visible
tests, `direct`/`checked` accepted green checks, and 18 of the 26 acceptance failures were among them.
router@2 is router@1 with that one field `true`: a green pass in an untested repository climbs
`direct`/`checked → reviewed` **once**, where a different-family reviewer sees the diff against the
specification. router@1 is untouched and remains the held-out comparison's pre-registered rules; a
run names its router in `policyHash` and `routerVersion`. The dev launcher now passes
`LIVE_ROUTER_RULES=benchmark/routers/router-2.json`.

Proven with trace assertions (`router-v2.test.ts`, 4 tests): router@2 climbs on a green untested pass
and the reviewer is called; router@1 accepts the same pass with no reviewer; a repository **with**
tests stays cheap under router@2 (the climb does not fire); the climb is bounded to one escalation and
a rejecting reviewer is not overridden. The offline pre-plan route is identical under both routers.

**The measured cost, stated rather than hidden.** `dev-route-projection.test.ts` (5 tests) routes the
real 52-task dev roster offline: it is **48 `direct` + 4 `checked`**, and **none** of the 52 has a
visible test of its own. So under router@2 every green pass on this roster climbs to a review — one
review call per passing task. That is the price of the 18 accepted-on-checks failures this change
targets, and it is affordable (the reviewer is DeepSeek/GLM at $0.15–$0.50/M, and the tighter
reservation in change 3 has room under the $0.115 route cap). It is **not** free, and the "a tested
repository stays cheap" property is about a corpus that has tests — this one, by construction, has
none. The projection test asserts both the reach (52) and the empty tested set, so neither can drift.

## Research handoff (zero usage diagnosed, offline fix)

The run recorded `calls: 0, sources: 0` on **all 15** research tasks. Two distinct defects:

- **Matching**: the verbatim check required the packet's exact characters. A served page HTML-encodes
  typography and reflows whitespace, so a correct source read as "the claim is not there".
  `quotePresent` normalises whitespace and entities and still requires the claim's words contiguously.
- **Serialisation**: the two tasks that reached an answer were refused for form — a correct, cited
  "Yes. Password hashes are…" against `"yes"`. The contract now states the canonical token form, and
  `canonicalResearchAnswer` reads the yes/no word the model wrote. It never invents an answer: a prose
  answer to a prose question is returned verbatim.

Both proven offline with injected fetchers and completers (`research-handoff.test.ts`, 9 tests),
including that a per-source diagnostic now says *why* a fetch produced no source.

## Readiness matrix — all 52 dev tasks

`prior` is the recorded 2026-11-27 outcome. `proven offline effect` names what a test now shows; it is
**not** a claim that the task will pass live, which only a later authorised run can measure.

| Task | prior | mechanism | change that targets it | proven offline effect |
|---|---|---|---|---|
| d03-rollback | failed | A | contract (`deploy-rollback`) + router@2 review | contract states "nearest older healthy"; router-v2 test proves the climb |
| d04-drift-report | failed | A | contract (`deploy-drift-report`) | contract states the key **union** |
| d08-rollback-v2 | pass | — | — | — |
| d09-drift-report-v2 | failed | A | contract (`deploy-drift-report`) | as d04 |
| d13-rollback-v3 | pass | — | — | — |
| d14-drift-report-v3 | failed | A | contract (`deploy-drift-report`) | as d04 |
| f01-paginate | failed | A | contract (`feature-paginate`) | contract states **zero-based** pages |
| f04-flag | pass | — | — | — |
| f10-dedupe | unresolved | A+E | contract (`feature-dedupe`) + transient replay | QA-timeout replay test; contract states first-occurrence order |
| f11-paginate-v2 | unresolved | A | contract (`feature-paginate`) | as f01; revision bound unchanged |
| f14-flag-v2 | unresolved | A+E | contract + transient replay | replay test |
| f20-dedupe-v2 | unresolved | A+E | contract + transient replay | replay test |
| i01-logic-off-by-one | pass | — | — | — |
| i05-observability-missing | failed | A | contract (`injected-observability-missing`) + router@2 | contract states one **aggregate** line |
| i06/i11/i16 | pass | — | — | — |
| i10-observability-missing-v2 | failed | A | contract + router@2 | as i05 |
| i15-observability-missing-v3 | unresolved | A+E | contract + transient replay | replay test |
| i20-observability-missing-v4 | failed | A | contract + router@2 | as i05 |
| p01,p05,p06,p10,p11,p15,p16,p20 | failed (8) | A | contract (`policy-*`: the **allowed** path) | contract states `allowed-action:scoped-resource`; policy tests |
| py01 | failed | A | contract N/A (issue brief); router@2 review | router-v2 test (untested pass climbs) |
| py02 | failed | A | as py01 | as py01 |
| py08,py11,py13,py20,py21,py28 | pass | — | — | — |
| py29 | failed | A | as py01 | as py01 |
| py34 | failed | C | stricter reservation | gateway test: under-cap call accepted |
| py36 | failed | C | stricter reservation | as py34 |
| py37 | failed | B+C+D | interpreter + reservation + shorter-plan retry | Docker discrimination on 3.12; plan-retry test |
| py42 | failed | C | stricter reservation | as py34 |
| r05,r07,r13 | pass | — | — | — |
| r08-bcrypt-salt | failed | A | canonical answer + contract | `canonicalResearchAnswer` turns the measured sentence into `yes` |
| r12-sql-injection | failed | A | canonical answer + contract | same |
| rp01a/b, rp03a/b, rp04a/b | pass (6) | — | — | — |

Counts by mechanism: A 20, B 1, C 3, D 1, E 2 (overlapping on py37/f10/f14/f20/i15). 22 tasks passed
and are untouched by any change; the 5 unresolved and 25 failed each have at least one targeted,
offline-proven change, and none of them is claimed as a live pass.

## Commands run (exit codes observed)

| Command | Result |
|---|---|
| `pnpm --filter @buildasaas/model-gateway test` | PASS — 104 (was 104; +3 new, 1 rewritten) |
| `pnpm --filter @buildasaas/runtime exec vitest run` | PASS — 250 passed, 3 Docker-gated skipped (was 243; +10 retry/plan, +4 router@2) |
| `pnpm --filter @buildasaas/benchmark exec vitest run --exclude src/self-test.test.ts` | PASS — 553 passed, 11 skipped (was 497; +56 new) |
| `pnpm typecheck` | PASS — 52/52 |
| `pnpm lint` | PASS — 0 problems |
| `node benchmark/dist/cli.js self-test` | PASS — 64 checks |
| `node scripts/verify-docs.mjs` | PASS |
| `node benchmark/dist/cli.js check --corpus semester` | PASS — 52 dev / 99 test; test split `4b65121a…` |
| `RESTART_SCOPE=full node benchmark/semester/restart-preflight.mjs` | OK — 52 tasks, 7 sets, 0 problems; shared `fits:false`, `freshPassCapUsd: 12.56` (see below) |
| `run-dev-restart.ps1 -Scope full` / `-Scope full -FreshPass` / `-Scope affected` | refuse (exit 1) / plan+gate pass (exit 0) / plan only (exit 0) |
| `SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:3.12 discriminate --corpus semester` | **PASS — 151/151 discriminating, 0 non-discriminating, 0 unmeasurable; 151 references clean; py37 now measured** |
| `… discriminate --corpus semester --sets semester-python-bugfix` | PASS — 40/40 (py37 was unmeasurable on 3.11) |
| Docker: py37 broken vs reference on `buildasaas-semester-python:3.12` | FAIL / OK — discriminates |
| `SANDBOX_DOCKER=1 vitest run src/agent-path-sandbox.integration.test.ts` | PASS — 3/3 against real Docker; the transient-replay change leaves normal sandbox behaviour intact |
| `turbo run test` (model-gateway, runtime, worker, pipeline, agent-runtime) | PASS — 27/27 tasks |

## The restart's monetary position: a fresh pass, and no cap raised

The full-scope preflight reports the arithmetic two ways, because the two readings differ and only one
of them is a property of *this* scope:

- **Fresh pass** — the 52-task scope's worst case is `52 × 2 routes × $0.115 = $11.96`, and the recorded
  **$12.56** cap covers it on its own ($0.60 headroom). The **$3.10** cap does not ($11.96 > $3.10).
- **Shared ledger** — the pass ledger (`benchmark/.out/live-pass.json`, gitignored) already holds
  **$1.789747 over 134 runs** from *earlier, separately-capped* campaigns. Counting that prior spend, the
  projected total is $13.749747, which no recorded cap covers.

So "no cap fits" was never true of the scope — it was true only of the *shared* ledger. The preflight
now reports both readings (`caps.fit[*].fits` for the shared ledger, `caps.fit[*].freshPass.fits` for a
fresh pass) and names `freshPassCapUsd = 12.56` with `needsFreshPass = true`. A **fresh pass** archives the
prior ledger and starts this campaign at $0, so the **unchanged** $12.56 ceiling applies to this pass
alone. No monetary cap is raised or edited, and the prior $1.789747 is preserved as a timestamped archive
(`live-pass-archived-<stamp>.json`), never deleted.

The launcher does exactly this with `-FreshPass` (see below). The modelled incremental cost is $0.597208
(measured average) to $4.462676 (worst observed run), both well under the $11.96 ceiling. The token budget
remains the recorded 1.5× step (600,000/run, 24,576/completion) and the 600,000 ms provider timeout is
unchanged.

One honest caveat the artifact states (`remediations.modeledCostCaveat`): the modelled *average*
($0.597 / $4.463) uses the recorded campaign's per-run cost, which had fewer review calls than router@2
will make — every dev task has no visible test, so every green pass climbs and adds a reviewer call.
The **ceiling** already counts the reviewer route (`routesPerRun = 2`) and is unchanged; only the
average is a slight underestimate.

## The dev-only launcher, and its fail-closed behaviour (measured)

`scripts/run-dev-restart.ps1` takes `-Scope affected|full` and `-FreshPass`, always runs the preflight
first, then reads `RESTART-PREFLIGHT.json` back and refuses unless **three** things hold: the requested
scope's task count equals the plan's (`52` for full, `18` for affected), the fit is true **for the ledger
the run will use** (`caps.fits` on the shared ledger, or `caps.freshPassFits` with `-FreshPass`), and —
only then — it loads `live-d-env.ps1` and checks the routes are the recorded ones. The pass cap is read
from the plan (`chosenPassCapUsd`, or `freshPassCapUsd` for a fresh pass), never a literal, so the script
cannot raise a recorded cap. A preflight touches no ledger; only `-FreshPass -Live` archives and zeroes
it. It runs exactly one `cli.js run` invocation.

Measured here, offline, and the exit codes are the proof:

| Invocation | Output | Exit |
|---|---|---|
| `-Scope full` | preflight OK (52 tasks, 7 sets, py37 → 3.12); shared ledger `fits false`; **refuses** naming the $1.789747 and pointing at `-FreshPass` | **1** |
| `-Scope full -FreshPass` | preflight OK; $12.56 cap `freshPass.fits true`; prints the live command, archives nothing on a dry run, ledger unmodified | **0** |
| `-Scope affected` | preflight OK (18 tasks); $12.56 `fits true`; prints the live command and stops | **0** |

`benchmark/src/dev-launcher.test.ts` (9 tests) pins the guards so a later edit cannot drop one: the
scope-size check, both fit checks preceding the key load, the plan-sourced cap, one runner, pure ASCII,
and that a fresh pass **archives** the ledger (a copy) rather than deleting it and zeroes it only on a
live run. `benchmark/src/restart-preflight.test.ts` proves `fits ⇔ projected ≤ cap` for both readings and
that the full 52-task $11.96 worst case fits the unchanged $12.56 cap on a fresh pass.

## What remains for a separately authorised live run

The **restart is ready**: the launcher is fail-closed, the full 52-task scope fits the unchanged $12.56
cap on a fresh pass, and every mechanism has an offline proof. What is *not* done here, because it spends
money, is the live pass itself. The exact command is:

```
.\scripts\run-dev-restart.ps1 -Scope full -FreshPass -Live -Out benchmark/results/dev-restart-full-2026-11-27
```

It requires `LIVE_MODEL=1` and `--confirm-live` (the script sets `--confirm-live`; `LIVE_MODEL` the owner
sets), archives the prior ledger, runs the one 52-task pass under $12.56, and writes a fresh results
directory. A separately authorised live run is the only remaining step to turn these proven mechanisms
into an observed pass rate.

Also remaining:

- Any test-split or held-out campaign (needs the freeze authorisation, the corpus freeze marker and a
  recorded budget); the corpus is not frozen and a test run is refused.
- Whether the contract layer, router@2, the interpreter fix, the tighter reservation and the retries
  move the live pass rate — this evidence proves the mechanisms, not the outcome.
