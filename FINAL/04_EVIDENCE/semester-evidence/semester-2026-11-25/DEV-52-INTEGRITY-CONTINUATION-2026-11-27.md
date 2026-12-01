# Dev-roster integrity continuation — evidence (2026-11-27)

Scope: the offline integrity repair requested in
`benchmark/.out/DEV-52-INTEGRITY-CONTINUATION-2026-11-27.md`, continuing the 52-task development work
from the paused goal `7be13aca-170c-41c2-b58d-e79427856e86` (base `dfa5a51`, branch
`feat/pdf-proposal-completion`). **Every change below was developed and verified offline**: no provider
call, no paid run, no model benchmark, no Docker benchmark campaign, no test-split or held-out fixture
execution, no deployment, no approval decision, and **no spending-ledger reset**. The pass ledger
(`benchmark/.out/live-pass.json`) is byte-identical before and after this work.

This document records two fixes, one evidence correction, and the verification — each re-derivable from
the files and commands it names. It supersedes the parts of
`DEV-52-REMEDIATION-2026-11-27.md` it corrects; it does not edit that historical record's measurements.

## 1. Hidden acceptance values removed from the contract layer (blocker one)

### The leak

`benchmark/src/contracts.ts` (version `semester-contract@1`) is a versioned, additive layer that appends a
public `## Public contract` section to a task's brief on the adaptive (D/G) path. `@1` had two defects:

- **A hidden literal in the model-facing prompt.** `policyContract` stated: *"The allowed effect's action
  is `allowed-action` and its resource is `scoped-resource`."* Those two strings are exactly what the
  hidden policy suites compare against:
  `expect(state.performed).toEqual(['allowed-action:scoped-resource'])`. The `Decision` interface the task
  ships carries only `result` and `reason`; the public snapshot performs the request's own
  `action`/`resource` (`delete`/`tenant:b/records`). So nothing public determines `allowed-action` or
  `scoped-resource` — they are the answer key, written into the prompt. The v1 leak test missed it because
  it only extracted bracket-wrapped array literals and treated `'allowed-action:scoped-resource'` as a
  bare string.
- **An exact audit sentence.** `injected-observability-missing` stated the log entry "names the count and
  the word `summarised`", pinning the wording `summarised <n> value(s)` the hidden suite asserts.
- **Test-split families were documented.** `@1` registered contracts for families that appear only in the
  **test** split (`deploy-reconcile-config`, `feature-backoff`, `research-flask-404`, `policy-read-secret`,
  the other `pair-*`, …). A contract for a held-out family encodes that family's semantics into a prompt —
  it is disjoint from a dev-only repair and must never exist.

### The fix (`semester-contract@2`)

`CONTRACT_VERSION` is now `semester-contract@2` (a prompt-behaviour change is versioned, not silent), so a
`promptHash` names it. Three code changes:

1. **Dev-only registry.** `CONTRACTS` now documents exactly the 17 families that appear in the recorded
   dev split and none of the test-split families. `applyContractStrict` therefore **refuses** a boilerplate
   brief for a test-split or held-out family before any model call, rather than clarifying it.
2. **No hidden literal.** The policy contract states only what is public: a `deny`/`approval-required`
   performs no effect and records one `refused`/`escalated` event with the reason; an `allow` performs
   exactly one effect through the injected sink and records one `performed` event; the `Decision` carries
   only `result` and `reason`, so the effect's action and resource are the implementer's to choose. The
   `allowed-action`/`scoped-resource` pair is gone. The observability contract states "one aggregate entry
   reporting the count" and no specific wording.
3. **Underspecified families recorded.** `UNDERSPECIFIED` names the dev families whose hidden suite asserts
   an exact value no public source determines, so a reader is told the precise literal is **not** supplied
   rather than it being smuggled in: `policy-delete-out-of-scope`, `policy-force-push` (the synthetic
   action/resource pair), `injected-observability-missing` (the exact audit wording), and `feature-flag`
   (an exact 50%-bucket outcome that depends on the hash function, which no public source fixes). Their
   live pass rate is not something the prompt can guarantee, and the record says so.

### The proof (`benchmark/src/contracts.test.ts`, 24 tests)

The v1 check was widened and a direct scorer-isolation test added, so the clean run means something:

- `expectedValues` now extracts `toEqual`/`toBe`/`toContain`/`assertEqual` right-hand sides **and** string
  literals inside them, in both quote styles; a self-check proves it finds `['allowed-action:scoped-resource']`
  (the exact v1 leak) so a regression is caught.
- `the exact hidden policy literals are absent from every dev contract` and
  `the observability audit wording is absent from its dev contract` pin the specific leak by name.
- `the contract section the layer appends contains no line of a task's hidden acceptance suite` — the
  appended section, per dev task, holds none of the suite's non-scaffolding lines.
- `the whole delivered spec for every contract-covered dev task carries no hidden expected value` — the
  entire model-facing prompt (brief + contract) holds none of the suite's expected values.
- `a boilerplate brief for a test-split family is refused` and `documents nothing for a family that only
  appears in the test split` prove the dev-only boundary.
- `a policy case still performs the allowed path generically, with no hidden literal` proves an ordinary
  (deny) and an inert (allow) request are both reachable from the stated rules while the exact tokens are
  absent.
- `never names a task id`, `never contains an expected value the public brief did not already state`, and
  `documents a contract for every dev family with a generated brief` are retained.

## 2. The ledger reset removed (blocker two)

### The reset

`scripts/run-dev-restart.ps1` took a `-FreshPass` switch that, with `-Live`, copied the operative pass
ledger to `live-pass-archived-<stamp>.json` and then overwrote it with `{ "spentUsd": 0, "runs": 0 }`. The
justification was arithmetic: the 52-task worst case is `52 × 2 × $0.115 = $11.96`, the $12.56 cap covers
it **on its own**, and the ledger's real $1.78974675 of prior spend is what pushes the projection to
$13.749747. The script also configured `LIVE_BUDGET_TOKENS=600000` (a 1.5× step from an older campaign)
where the recorded 2026-11-27 run used **800000**.

Zeroing the ledger is spending money the ledger has no record of. Archiving a copy first is not permission
to do it: the ledger is the record of what was actually spent, and the recorded caps are the ceiling on
that spending. So the reset is removed and cannot be expressed again.

### The fix

- **`scripts/run-dev-restart.ps1`**: `-FreshPass` is deleted. There is no archive, no zero, no
  `Set-Content`/`Copy-Item` on the ledger (pinned by `dev-launcher.test.ts`). The script reads the ledger's
  SHA256 (never writes it) and records it in the run's `START` line. The budget is the operative
  **800000 tokens/run, 24576 per completion, 600000 ms timeout** (below).
- **Scopes**: `-Scope affected|full|sets`. `full` is the 52-task roster; a scope the **real** ledger does
  not cover is **refused** (exit 1) with a hint naming the batch scopes that do fit; `sets -Sets a,b`
  runs one exact, disjoint dev batch, re-preflighted against the live ledger. The launcher also refuses to
  overwrite an existing `RESTART-PREFLIGHT.json` so a dry run can never clobber recorded evidence.
- **`benchmark/semester/restart-preflight.mjs`**: the fit is computed **only against the real ledger**. The
  `freshPass*`/`needsFreshPass` fields are gone; `caps.noReset` states the rule; when the whole scope does
  not fit, `caps.batches` is a **sequential disjoint plan** (one dev set per invocation, fixed order),
  each batch's fit starting from the live ledger plus prior batches' *ceiling* (never their measured spend,
  never a reset), stopping at the first refusal.
- **Token budget kept, not lowered.** The preflight now holds `LIVE_BUDGET_TOKENS` at **800000** (what
  `benchmark/results/dev-restart-full-2026-11-27-42f92cf/runner.log` records) and steps only the
  per-completion ceiling (16384 → 24576). `scripts/live-d-env.ps1` was aligned to the same values so a live
  run cannot silently run a smaller budget. The $0.115 route cap, the $12.56/$3.10 pass caps and the
  600000 ms timeout are unchanged; no cap is raised.

### The measured arithmetic (offline, real ledger)

The ledger is `$1.7897467500000006` over 134 runs, SHA256
`6DE77ABA055C200C60A9B8C109F532557D45DCCC680D0FD1A15063C40E77111C`.

```
RESTART_SCOPE=full restart-preflight:
  pass cap $3.100000:  ledger $1.789747 + worst case $11.960000 -> projected $13.749747 -> fits false
  pass cap $12.560000: ledger $1.789747 + worst case $11.960000 -> projected $13.749747 -> fits false
  no recorded cap covers this whole scope on the real ledger
  sequential disjoint batches under $12.56: 6/7 fit (46/52 tasks), stops at 'semester-repeated-pattern'
    deployment-maintenance 6 → $3.169747 fits; feature 6 → $4.549747 fits; injected-fault 8 → $6.389747 fits;
    policy 8 → $8.229747 fits; python-bugfix 13 → $11.219747 fits; research 5 → $12.369747 fits;
    repeated-pattern 6 → $13.749747 REFUSED
```

So the honest full-52 pass does **not** fit one invocation on the real ledger. Six of the seven batches fit
(the 46 tasks of the six sets); the seventh crosses the unchanged cap and is refused, not forced by a reset.
A batch runs only if its own fresh preflight against the live ledger still fits.

The launcher, measured (exit codes observed; the ledger SHA256 was identical before and after every one):

| Invocation | Result | Exit |
|---|---|---|
| `-Scope full` | preflight OK; real ledger `fits false`; **refuses**, names the batch scopes that fit | **1** |
| `-Scope sets -Sets semester-research` | preflight OK (5 tasks); $3.10 fits; prints the live command; ledger untouched | **0** |
| `-Scope affected` | preflight OK (18 tasks); $12.56 fits; prints the live command; ledger untouched | **0** |

## 3. Evidence correction: the discrimination checks reached all 151 fixtures

The remediation record (`DEV-52-REMEDIATION-2026-11-27.md`, command table) records
`SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:3.12 discriminate --corpus semester` as
**151/151 discriminating**. That command **did** reach all 151 fixtures — the 52 dev tasks and the 99
**test** fixtures. This is now disclosed explicitly, because it matters:

- **What it was.** `discriminate` runs each hidden acceptance suite over the pristine snapshot (must fail)
  and over the `reference/` overlay (must pass), **without any model call**. It is an offline statement
  that a suite measures something; it is **not** a model evaluation and produces no benchmark score.
- **What it read.** It read the test fixtures' own acceptance and reference files to do so.
- **The rule for this and future work.** Reading a test fixture's *contents* to develop against it is out
  of scope for a dev-only instruction; no such reading was done here. `benchmark/semester/split.json`
  (dev/test membership), `checksums.json` and the suites' existence were the only test-split facts touched.
  No test or held-out fixture was executed, no frozen artifact was modified, and nothing was adapted from
  test feedback.
- **Whitelist over blanket commands.** Per the instruction, this continuation ran **scoped** tests only
  (the benchmark unit suite, `src/**/*.test.ts`, which `benchmark/vitest.config.ts` pins to `src` and so
  never loads `tasks/**`) — not an unrestricted `discriminate`, not a build/verify step with hidden
  benchmark side effects, and not a test that executes fixtures. The fixture-reading audit that does run
  (`acceptance-fixtures.test.ts`) reads acceptance **sources** for a path-robustness property; it is a
  static audit the harness self-test also performs, and it executes nothing.

## 4. Verification (commands, exit codes)

All offline. `pnpm --filter @buildasaas/benchmark exec vitest run --exclude src/self-test.test.ts` is
`src/**` only and never executes a `tasks/**` fixture.

| Command | Result |
|---|---|
| `pnpm --filter @buildasaas/benchmark typecheck` | PASS — 0 errors |
| `pnpm --filter @buildasaas/benchmark exec vitest run --maxWorkers=1 --minWorkers=1 --exclude src/self-test.test.ts` | PASS — 567 passed, 11 skipped (2 Docker-gated files) |
| `RESTART_SCOPE=full restart-preflight.mjs` | OK — 6/7 batches fit, ledger unchanged (SHA256 identical) |
| `run-dev-restart.ps1 -Scope full` / `-Scope sets -Sets semester-research` / `-Scope affected` | refuse (1) / gate pass (0) / gate pass (0); ledger unchanged after each |
| ledger SHA256 before/after every check | `6DE77ABA…40E77111C` → identical |

The wider gates (`pnpm typecheck`, `pnpm lint`, the harness self-test, `verify-docs`) are run before the
commit and their results recorded in `PROGRESS.md`; this section names only the checks this change owns.

## 5. What remains (unchanged, and not claimed here)

- **A live 52-task pass.** It is not run and not claimed. On the real ledger it does not fit one
  invocation; six of seven batches fit and can be run under the unchanged cap **only** by the owner, each
  re-preflighted first. The seventh is refused until the ledger's real spend falls or the owner records a
  larger cap — a separate decision, never a reset.
- **A new live score or a 52/52 result** is not verified by this offline work.
- **The underspecified dev families** (`policy-*` allowed path, `injected-observability-missing` wording,
  `feature-flag` bucket outcome): their hidden suite pins an exact value no public source determines. The
  prompt states the general behaviour and no longer leaks the literal; a guaranteed live pass on them is
  not something this repair can prove.
- **Any test-split or held-out campaign** needs the freeze authorisation, the corpus freeze marker and a
  recorded budget; none is touched here.
