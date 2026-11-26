# Dev-harness check remediation — 2026-11-26

Scope: the wrong-language during-run check recorded in
`docs/evidence/semester-2026-11-25/DEV-HARNESS-ERRATA-2026-11-26.json`. Everything below ran offline in
this checkout. No provider call, no Docker run, no benchmark run, no test-split or held-out execution and
no deployment was made. The recorded results, the errata and every historical evidence file are
unmodified; no candidate was upgraded to an end-to-end pass.

## The defect

`LIVE_AGENT_CHECKS` was one universal list — `node /opt/acceptance/check.mjs` (a TypeScript typecheck) and
`node /opt/acceptance/suite.mjs`. A Python or research workspace holds no TypeScript, so `check.mjs`
exited **2** ("no TypeScript file found in the workspace; refusing to report a pass") on the code stage
of every such run. The revision bound was exhausted before the hidden acceptance suite ran; the suite
then passed. The errata records seven such candidates: five `semester-python-bugfix`, two
`semester-research`.

## The fix

- `benchmark/src/task-checks.ts` derives the check from the task's manifest and set:
  - TypeScript sets → the configured `LIVE_AGENT_CHECKS` (the real typecheck and visible-test run);
  - `semester-python-bugfix` → a Python compile check, `python -c`, in the **same** `python:3.11-slim`
    image the hidden `.py` suite uses. It compiles bytes (PEP 263 / UTF-8 BOM handled as the interpreter
    does), imports nothing, and refuses a workspace with no Python source (exit 2);
  - `semester-research` → an answer-shape and citation-evidence check, `node -e`, in the acceptance
    image. It requires a non-empty `answer`, at least one string citation, every citation to be a
    permitted `sources.json` URL with a non-empty quoted claim, and refuses malformed packets (exit 2).
    It never compares the answer with the hidden key.
  - A set that does not match its acceptance language, a snapshot without the source its set requires,
    or an unknown set is refused **before the first model call** with a task diagnostic.
- `AgentPathCheck` gained an optional `image`. The runtime's tester (`agent-path.ts`) and the E/F loop
  (`single-agent-audit.ts`) and the benchmark's reduced path (`live-executor.ts`) honour
  `check.image ?? config.image`. Checks run at every stage they already ran at: the code stage, the
  tester, and A/B's reduced test stage.
- Final acceptance, `applyScore` qualification and the independent review are untouched. The QA
  specialist is TypeScript by construction (`qa/spec.acceptance.ts` + vitest), so it is not run on Python
  or research tasks; the review still runs (proved below).
- `benchmark/acceptance/check.mjs` resolves its compiler from its own directory, then the repository
  root, and names a missing compiler as an image defect (exit 2). In the image the first candidate is
  `/opt/acceptance/node_modules/typescript`, so container behaviour is unchanged.

## A, B and D audit

| Path | Verification it runs | Visible-test false pass? | Diagnostics |
|---|---|---|---|
| A | `verification: none` — no checks, by definition. The task plan is still validated; a malformed task fails before a call. Final acceptance is the hidden suite. | No: A never uses a visible test as evidence. | Empty check plan is exempt for A; a malformed task names itself. |
| B | Reduced path: plan → code → test. The `test` stage runs the task-aware plan, with each check's own image. | No: `fixedTests` drops `*.test.*`/`*.spec.*` writes; final acceptance is hidden. | A configuration that runs checks with an empty plan is refused before a model call, naming the configuration. |
| D | Agent path: code stage and tester both run the same task-aware plan; per-check image honoured. | No: `fixedTests` on the agent path drops test writes; QA is TypeScript-only; acceptance is hidden. | A missing Python/acceptance image, missing sources packet or missing compiler exits 2 with a named cause; a host launch failure still names the host. |

## Replay of the seven blocked candidates

Run through the same plan the executor uses, against the workspace each recorded run left behind
(`benchmark/.out/live-runs-d-deepseek-{restart,resume}-2026-11-26/runs/<id>__D__0/workspace`):

| Task | Check | Image | Exit | Output | Recorded baseline |
|---|---|---|---|---|---|
| `py08-packaging-1318-version-non-string` | python-syntax | python:3.11-slim | 0 | `python-check: 1 file(s) compile` | unresolved / acceptance passed / blocked correct change 1 |
| `py11-pytest-15337-nodeid-missing-cache` | python-syntax | python:3.11-slim | 0 | `python-check: 1 file(s) compile` | same |
| `py13-pytest-14912-fresh-deprecation-warnings` | python-syntax | python:3.11-slim | 0 | `python-check: 3 file(s) compile` | same |
| `py20-pydantic-13460-validate-as-serialization` | python-syntax | python:3.11-slim | 0 | `python-check: 4 file(s) compile` | same |
| `py21-urllib3-5346-cached-key-replaced` | python-syntax | python:3.11-slim | 0 | `python-check: 1 file(s) compile` | same |
| `r07-tcp-close` | research-answer | buildasaas-acceptance:2 | 0 | `research: answer "FIN" with 1 permitted citation(s)` | same |
| `r13-cache-control` | research-answer | buildasaas-acceptance:2 | 0 | `research: answer "Cache-Control" with 1 permitted citation(s)` | same |

The erratum's own `sha256` for both result sources was recomputed and matched by
`task-checks.replay.test.ts`. The seven remain `unresolved`, `endToEnd: unverified`,
`independentReviewRan: false`; their recorded outcomes were not edited.

## Commands run and their results

| Command | Result |
|---|---|
| `pnpm --filter @buildasaas/runtime typecheck` / `build` | PASS — exit 0 |
| `pnpm --filter @buildasaas/benchmark typecheck` / `build` | PASS — exit 0 |
| `npx eslint` on the changed TypeScript files | PASS — 0 problems |
| `pnpm --filter @buildasaas/runtime exec vitest run src/agent-path.test.ts src/single-agent-audit.test.ts` | PASS — 105/105 |
| `pnpm --filter @buildasaas/benchmark exec vitest run src/task-checks.test.ts src/task-checks.executor.test.ts src/task-checks.replay.test.ts` | PASS — 37/37 (20 + 7 + 10) |
| `pnpm --filter @buildasaas/benchmark exec vitest run src/live-executor.test.ts` | PASS — 102 passed, 1 skipped |
| `pnpm --filter @buildasaas/benchmark exec vitest run --exclude src/self-test.test.ts` | 476 passed, 11 skipped; **2 pre-existing failures** (below) |
| `node benchmark/dist/cli.js self-test` | PASS — 64 checks |
| `pnpm typecheck` | PASS — 52/52 tasks |
| `pnpm lint` | PASS — exit 0 |
| `node scripts/verify-docs.mjs` | PASS |

New tests, all offline and through the real entry points:

- `benchmark/src/task-checks.test.ts` (20): plan per set, per-check image, fail-closed malformed tasks,
  and the actual `check.mjs`, `python -c` and `node -e` commands executed against passing and failing
  TypeScript, Python (including a UTF-8 BOM) and research fixtures.
- `benchmark/src/task-checks.executor.test.ts` (7): A, B and D through `createLiveExecutor`; the Python
  and research plans reach the runner with their own images and no `check.mjs`; TypeScript is unchanged;
  D does not run the TypeScript QA specialist on a Python task and still reviews; an empty plan is
  refused for B and exempt for A; a malformed task fails before any model call.
- `benchmark/src/task-checks.replay.test.ts` (10): recomputes the errata hashes, matches all seven
  recorded baselines without modifying them, and replays each recorded workspace through its new check.

## Pre-existing failures, not caused by this change

The full benchmark suite reports two failures that read committed live state and the gitignored spend
ledger:

1. `campaign-gates.test.ts` expects the capstone approval to be `pending`/`awaiting-approval`. Commit
   `8502e11` (2026-11-26 09:13, already in this branch before this pass) recorded the owner-approved
   redeploy; the committed state is `phase: completed`, approval `approved`.
2. `cost-estimate.test.ts` expects the live pass ledger to reconcile to exactly the three capstone
   attempts. The ignored `benchmark/.out/live-pass.json` now also carries the dev campaign spend
   ($0.91424475), which the record does not attribute to those attempts.

Neither test imports `task-checks`, `images`, `live-executor`'s check plan or any file changed here.
`git diff --name-only HEAD` lists only the six tracked files named in this pass; the two gate scripts and
their inputs are untouched. Fixing that state is a separate decision about the approved run and the
ledger, and was deliberately not made here.
