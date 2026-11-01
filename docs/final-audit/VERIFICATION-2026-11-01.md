# Verification evidence — 2026-11-01

Environment: Windows, Node 24.15.0, pnpm 12.6.0. Isolated PostgreSQL
`audit_recovery_20261031_v2` at `127.0.0.1:55432`, Redis at `127.0.0.1:56379`,
`BUILDASAAS_INTEGRATION_TESTS=1`. Tests run with `NODE_ENV=test`; this tool shell exports
`NODE_ENV=production`, which makes the React control-UI suite fail with production `act()` errors.
`NODE_OPTIONS=--max-old-space-size=768` for Vitest; ESLint ran with the default heap.

Committed tree: **`8daf142`** on `final-audit` — one local commit, nothing pushed or deployed.

## Gates

| Command | Result |
|---|---|
| `corepack pnpm exec turbo run build typecheck --force --concurrency=1` | exit 0 — 54/54 tasks, 0 cached, 1m20s (working tree) and 1m44s (clean copy) |
| `corepack pnpm lint` | exit 0 |
| `node scripts/verify-docs.mjs` | OK |
| `git diff --check` | exit 0 |
| per-package `vitest run --maxWorkers=1 --minWorkers=1` | 27/27 packages exit 0 — 1,573 passed / 26 skipped |
| `workflow` re-run with `REDIS_INTEGRATION=1` | exit 0 — 22/22 passed, the 7 Redis-gated tests now run |
| `node scripts/verify-db.mjs` | exit 0 — 27 gated suites across 7 packages, 24 RAN, 3 named GATED OFF |
| Docker-gated: sandbox / agent-path sandbox / deployment compose | 5 passed + 1 gate marker skipped / 3 / 3, all exit 0 |
| benchmark acceptance image (`LIVE_ACCEPTANCE_DOCKER=1`) | 8/8 passed, exit 0 (85.15s) |
| `corepack pnpm verify:live` | 9 checks, exit 0, no model call and no network |
| `node benchmark/dist/cli.js self-test` | exit 0 — 54 checks |
| benchmark A/B/C (`--executor synthetic`, test split) + 3 `compare` runs | exit 0 — 144 runs each; A 0.431, B 0.604, C 0.931 `taskSuccess` |
| clean copy: `pnpm install --frozen-lockfile --offline` | exit 0 — 6.5s from the local store |
| clean copy: committed-tree rehearsal | `serve:smoke` run `succeeded`; fake-model run `run-fe1fe7a1…` `succeeded`, 6 events, 3 `model.usage`, 1 applied effect with an owner token, chain valid |

## Regression baselines (a new test must fail without its fix)

| Reverted change | Result |
|---|---|
| `MemoryGovernor.maintain()` back to the pre-FA-045 whole-row `saveItem` | 2 failed / 22 passed, exit 1 — in-memory and PostgreSQL interleave cases both read score `0` instead of `0.6` |
| the FA-049 refusal in `assertQueueDrained` neutralised | 7 failed / 6 passed, exit 1 — including all 3 real PostgreSQL+Redis drain cases |

Both files were restored byte-for-byte (verified by hash) and re-ran green.

## Per-package matrix

```
agent-runtime 89; api 29; approvals 13; architecture 9; benchmark 313 (+8 skipped, 718.2s);
concepts 17; contracts 11; control-ui 21; deployment 104 (+3 skipped); evaluation 13; growth 6;
implementation 8; memory 141; model-gateway 128; observability 26; operations 29; orchestrator 41;
pipeline 5; policy 23; research 60; runtime 197 (+3 skipped); sandbox 39 (+5 skipped);
shared-types 2; spec 11; verification 7; worker 216; workflow 15 (+7 skipped)
```

The 26 skips are 5 files behind Docker/Redis gates: deployment compose 3, runtime agent-path-sandbox 3,
sandbox docker 5, workflow redis 5 + breaker 2, and benchmark's acceptance image 8. Every one of them was
then run with its gate open and passed: workflow re-ran with `REDIS_INTEGRATION=1` → **22/22, no skips**;
sandbox 5 (+1 test that asserts the gate itself), runtime agent-path 3, deployment compose 3, acceptance
image 8/8. No gated suite is counted as a pass without having run.

## Rehearsal from the commit

`git archive 8daf142` → `C:\Users\abort\AppData\Local\Temp\ba-demo\tree` (the commit, never the dirty
tree) → offline install → 54/54 build/typecheck → fresh database `audit_demo_20261101_fake` and Redis
`buildasaas-demo-redis-20261101:56395` (both removed afterwards). Evidence, including the worker's
`drain check passed … at epoch 0019_effect_claim_owner` line and the run/event/`stage_effect` records, is
in [`evidence/demo-2026-11-01-fake-model/`](evidence/demo-2026-11-01-fake-model/README.md). The model in
that rehearsal is a deterministic in-process fake: **no provider was called and nothing was spent**.

## Caveats

- A single-command `turbo run test --force --concurrency=1` is memory-bound on this 7.7 GB host (~0.6 GB
  free): a Vitest worker exits unexpectedly after the benchmark. The 27 suites are therefore evidenced as
  a per-package matrix plus the benchmark package.
- One Docker-gated case timed out once (`sandbox timed out and Docker cleanup did not finish`) under that
  pressure and passed on retry; the stray compose container from the deployment suite was removed first.
- Owner tokens fence ledger mutations between attempts only. A live A/B/C comparison needs an approved
  spend and was not run; the recorded comparison is the harness's synthetic executor, i.e. modelled.
- The repository verdict is **NOT READY** for deployment; the named gaps are in
  [`08-FINAL-READINESS.md`](08-FINAL-READINESS.md).
