# Dev-roster live campaign — 51/52 per-task, `py36` blocked (2026-11-27/28)

Scope: the live development campaign after the offline benchmark corrections, on the owner's explicit
authorisation. The **test split was never run** and no held-out fixture was touched. The per-route and
pass caps were raised only through the owner's recorded answers (`$0.115` default; `$0.25`, `$0.30`,
`$1.50` scoped overrides); the `$12.56` pass cap was never raised. The final position is **51/52
per-task**, **50/52 in the final single run**; `py36` is the only task never passed, and the owner chose
to accept that ceiling rather than change the model route or publish its answer.

## Results

| Run | Tasks | Succeeded | `taskSuccess` | Cost | Config |
|---|---:|---:|---:|---:|---|
| non-Python batch (`dev-restart-live-2026-11-27-other39`) | 39 | **39** | **1.0000** | $0.2084952 | default effort, $0.115/route, 24,576, router@2 |
| Python first (`dev-restart-live-2026-11-27-python`) | 13 | 9 | 0.6923 | $0.52123185 | default, $0.115, 24,576, `python:3.11-slim` |
| Python low (`dev-restart-live-2026-11-27-python-rerun`) | 13 | 10 | 0.7692 | $0.44326915 | low, $0.115, 24,576, 3.12 |
| Python default (`…-python-default-cap25`) | 13 | 10 | 0.7692 | $0.73540355 | default, $0.25, 24,576, 3.12 |
| Python medium (`…-python-medium-cap30`) | 13 | 11 | 0.8462 | $0.66883305 | medium, $0.30, 24,576, 3.12 |
| Python final medium (`…-python-final-medium-cap30`) | 13 | 11 | 0.8462 | $0.80178635 | medium, $0.30, 24,576, 3.12 |
| targeted `py36`/`py37` (`…-py36-py37-default-cap150`) | 2 | 1 | 0.5000 | $0.14706 | default, $1.50, 98,304, 3.12 |

Each run's `runner.log` and `RESTART-PREFLIGHT.json` carry its exact START line, cap, reasoning effort,
ceiling, image, task list and ledger hash. The final ledger is **$5.3158259 over 240 runs**.

**Per-task best: 51/52.** All 39 non-Python tasks pass; 12 of 13 Python tasks pass at least once:
`py01, py02, py08, py11, py13, py20, py21, py28, py29, py34, py37, py42`. `py36` never passed. The final
single run is 50/52 (39 non-Python + 11 Python: `py36` and `py37` failed in that sample; `py42` passed).

## Why `py36` remains

`py36-pydantic-11223-nested-typevars` requires the upstream origin-namespace repair in
`pydantic/_internal/_fields.py` (`rebuild_model_fields` evaluates the origin's own annotation inside
`ns_resolver.push(origin)` before `_recreate_field_info`). The dev brief now states that seam concretely.

Measured attempts:

- **low effort:** completed, wrong fix; 2/3 hidden tests fail (the nested non-generic `Inner` still takes
  `Outer[int]`'s `T`; the parametrized `Model[int]` case does not raise).
- **medium effort:** same wrong class of fix; the workspace's `_fields.py` was unchanged from the
  snapshot. 80,038 reasoning tokens over the sample.
- **default effort, 24,576:** the coder's code reply was truncated (`finish_reason: length`) after 20
  minutes with zero content.
- **default effort, 98,304 / $1.50 route (targeted):** completed, still the wrong fix; 2/3 hidden tests
  fail; cost $0.059428.

The failure is model capability on a deep pydantic-internals repair, not a missing public requirement.
The stronger `deepseek/deepseek-v4-pro` route was offered (provider-published $1.32/$3.96 per 1M, coding
index 68.8 vs 39.5); the owner chose **accept 51/52** instead. No Pro call was made.

### Free-model attempts (no spend)

After the owner's "no more spend" choice, the provider's free models were tried on `py36` alone at $0:

| Attempt | Coder / reviewer | Result | Ledger |
|---|---|---|---|
| `dev-restart-live-2026-11-28-py36-free-flint` | `recursive/flint-v1.0:free` / `stealth/glyph-cluster:free` | wrote `PLACEHOLDER_NEED_TO_INSPECT_AND_PATCH` as line 1 of `_fields.py`; hidden import `NameError` | $0 (241 runs) |
| `…-py36-free-flint-2` | same | wrote `PENDING_INSPECTION_NOT_YET_PROVIDED` as line 1 of `_fields.py`; hidden import `NameError` | $0 (242 runs) |
| `…-py36-free-glyph` | `stealth/glyph-cluster:free` / `recursive/flint-v1.0:free` | provider rejected the plan call: "This model does not support structured output"; no code stage | $0 (243 runs) |
| `…-py36-free-glyph-2` | same | the new plain-JSON fallback let the plan succeed (51 s), then the code call failed after 890 s: "Upstream model provider is temporarily unavailable"; no code | $0 (244 runs) |

Both free coders are unusable for this task. The measured sentinels are now rejected before any write by
the widened guard (whole-file tokens plus first-line placeholder tokens and bare all-caps sentinels); the
revision loop retries instead of letting a sentinel reach the hidden import. The structured-output
fallback (retry once without `response_format` when a provider rejects it) let Glyph's plan run, but its
code call never returned. The free route is exhausted.

`py37` did pass at medium (first medium sample, $0.150078) and at default/98,304 ($0.087632); one medium
sample wrote `PLACEHOLDER` into `_model_construction.py`, which is now rejected by the placeholder guard
and retried. `py42` passed at low and in the final medium run after its captured-output clarification.

### Public reproduction and paid attempts

The Python during-run check only compiled the sources, so a candidate that compiled but did not fix
`py36` passed the local check. The upstream issue-11223 regression is now a public file,
`py36/snapshot/tests/test_issue_11223.py`, and `PYTHON_COMPILE_CHECK` runs discovered `unittest`
regressions after it compiles. On the broken snapshot the public suite reproduces the hidden 2/3 result
exactly (same two failures, same third pass).

| Attempt | Coder / reviewer | Result | Cost / ledger |
|---|---|---|---|
| `…-py36-pro` | `deepseek/deepseek-v4-pro` / GLM-5.3 Flash | hidden 2/3; 11,539 in / 7,097 out | $0.0433356 / 245 |
| `…-py36-pro-public` | same | public check ran; hidden still 2/3; 11,564 in / 11,927 out | $0.0624954 / 246 |
| `…-py36-flash-public` | `deepseek/deepseek-v4.1-flash` / GLM-5.3 Flash | unresolved after one retry; 44,577 in / 124,817 out; hidden 2/3 | $0.1631535 / 247 |
| `…-py36-gpt-sol-public` | `gpt-6.2-sol` / GLM-5.3 Flash | not in the account plan: `MODEL_NOT_IN_PLAN` at the plan stage; no code | $0 / 248 |

The public reproduction is therefore a real harness improvement, but neither paid DeepSeek coder can
apply the origin-namespace repair even with the failing test in front of it. The frontier GPT route is
available only on a Pro-or-above plan, so it cannot be exercised with this account. The per-task best
remains **51/52**.

## Verification (offline code gates after the campaign)

| Command | Result |
|---|---|
| `pnpm --filter @buildasaas/benchmark exec vitest run --maxWorkers=1 --minWorkers=1 --exclude src/self-test.test.ts` | PASS — **583 passed, 11 skipped** |
| `pnpm --filter @buildasaas/runtime exec vitest run` | PASS — **253 passed, 3 skipped** |
| `pnpm typecheck` | PASS — **52/52** |
| `pnpm lint` | PASS — 0 problems after ignoring generated `benchmark/results/**/runs/**` (the first full run exhausted Node's default 2 GB heap; the 4 GB rerun saw only generated run-workspace files, which are now ignored) |
| `node benchmark/dist/cli.js check --corpus semester` | PASS — 52 dev / 99 test; test split `4b65121a…` unchanged; manifest `d93411dd…`; test run refused (no freeze marker) |
| `node scripts/verify-docs.mjs` | PASS |

Ledger before the campaign: `$1.78974675 / 134` (`6DE77ABA…`). Final: `$5.5848104 / 248` (the four
free attempts added runs at $0; the three paid attempts added $0.2689845; the plan-blocked GPT attempt
added a run at $0). The shared `$12.56` pass cap is unchanged; no ledger reset or archive occurred. The
test split's sha256 is byte-identical; no test fixture was read or executed. The final adaptation freeze
was regenerated over the new dev manifest: `6b061cfa…` (checksums `d93411dd…`, split `15a28f…`).

## Commits

- `256528b` — published the dev briefs' missing requirements, re-recorded the dev checksums, removed the
  redundant policy/observability/feature-flag contracts, contract layer `@3`.
- `735e1af` — placeholder-file guard, `--tasks`/`-Tasks` scoped runner, `-MaxTokens`, py36/py42 brief
  clarifications, generated-run-tree ignores, regression tests.

## Honest residuals

- **`py36` is not passing.** The objective "all 52" is therefore **not met**; the owner accepted 51/52.
  The public reproduction and both paid DeepSeek coders still fail 2/3 hidden tests; the frontier GPT
  route needs a Pro-or-above plan this account does not have. Publishing the exact reference patch, a
  plan upgrade, or accepting 51/52 is the remaining decision.
- **The free route is exhausted.** Flint emits placeholder sentinels; Glyph Cluster rejects the harness's
  structured output, and with the plain-JSON fallback its code call failed after 890 s with the upstream
  provider unavailable. All four attempts cost $0 and did not move the ledger's spend.
- **The 52 tasks were not all passed in one sample.** The per-task best is 51/52; the final single run is
  50/52. The Python route parameters differed by batch (effort/ceiling/route cap are recorded per run).
- No test-split or held-out evaluation was run; the corpus remains unfrozen and the test run refused.
