# Verification evidence — 2026-11-01

Environment: Windows, Node 24.15.0, pnpm 12.6.0. Isolated PostgreSQL
`audit_recovery_20261031_v2` at `127.0.0.1:55432`, Redis at `127.0.0.1:56379`,
`BUILDASAAS_INTEGRATION_TESTS=1`. Tests run with `NODE_ENV=test`; this tool shell exports
`NODE_ENV=production`, which makes the React control-UI suite fail with production `act()` errors.

## Commands and results

| Command | Result |
|---|---|
| `corepack pnpm exec turbo run build typecheck --force --concurrency=1` | exit 0 — 54/54 tasks, 0 cached, 2m05s |
| `corepack pnpm lint` | exit 0 |
| `node scripts/verify-docs.mjs` | OK |
| `git diff --check` | exit 0 |
| per-package `vitest run --maxWorkers=1 --minWorkers=1` | 26/26 packages exit 0 — 1,225 passed / 18 skipped |
| benchmark self-test case 1 (`passes every check against the shipped corpus`) | pass, 453.6s (final rerun) |
| benchmark self-test case 2 (`covers the guard, the ablations, the metrics and a broken fixture`) | pass, 380.2s |
| benchmark self-test case 3 (`fails when the recorded split is missing`) | pass, 5ms |
| benchmark remaining 22 files | 310 passed / 8 skipped, 26.94s |
| combined test matrix | 27/27 packages — 1,538 passed / 26 skipped |
| `node scripts/verify-db.mjs` | exit 0 — 25 gated suites RAN across 7 packages, 3 named GATED OFF |
| Docker-gated: sandbox / agent-path sandbox / deployment compose | 5 passed + 1 marker skipped / 3 / 3, all exit 0 |
| benchmark acceptance image (`LIVE_ACCEPTANCE_DOCKER=1`) | 8/8 passed, exit 0 |
| `corepack pnpm verify:live` | 9 checks, exit 0, no model call and no network |
| clean copy: `pnpm install --frozen-lockfile --offline` | 297 packages reused, 0 downloaded |
| clean copy: build/typecheck, memory, runtime | 54/54 / 125 / 197 passed |

The first `verify:db` attempt hit a transient Vitest worker OOM with 0.86 GB free; rerunning with
`NODE_OPTIONS=--max-old-space-size=768` passed 25/25 gated suites. The same heap cap was used for the
final package matrix and benchmark chunks (ESLint needs the default heap; it OOMs at 768 MB).

## Per-package matrix

```
agent-runtime 89; api 23; approvals 13; architecture 9; concepts 17; contracts 11;
control-ui 21; deployment 104 (+3 skipped); evaluation 13; growth 6; implementation 8;
memory 125; model-gateway 128; observability 26; operations 29; orchestrator 41;
pipeline 5; policy 23; research 60; runtime 197 (+3 skipped); sandbox 39 (+5 skipped);
shared-types 2; spec 11; verification 7; worker 203; workflow 15 (+7 skipped)
```

## Live run (user-authorized; recorded by the review session, artifacts re-checked)

- Run `audit-review-live-20261101-87517538`: `run.json` status `succeeded`.
- Database `audit_review_20261101_01`: 4/4 `stage_effect` rows applied, 4/4 with a non-null `owner_token`.
- `independent-check.txt`: `independent addition cases passed`.
- Usage: DeepSeek V4.1 Flash 1,068 input / 911 output tokens, gateway estimate $0.0014136;
  Beam 584 input / 173 output, gateway estimate $0.0003828. Estimates, not provider invoices.

## Caveats

- A single-command `turbo run test --force --concurrency=1` is memory-bound on this 7.7 GB host
  (0.86 GB free): a Vitest worker exits unexpectedly after the benchmark. The 27 suites are therefore
  evidenced as the foreground per-package matrix plus the three benchmark chunks above.
- Owner tokens fence ledger mutations between attempts only. External fencing, stalled-claim
  recovery, mixed old/new worker rollout, a committed-tree demo and a benchmark comparison remain
  open; the repository verdict is still NOT READY for deployment for those reasons.
