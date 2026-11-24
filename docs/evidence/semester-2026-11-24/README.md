# Verification evidence — 2026-11-24

Raw gate output for the resume from commit `74c17cc`. Each `.log` holds, in order: the gate name, the
ISO-8601 start timestamp, the exact command, the merged stdout+stderr verbatim, the ISO-8601 end
timestamp, and the exit code. No gate prints a secret; a scan of every file here for the provider API key
found **0 occurrences**.

| Gate | Log | Started | Ended | Exit |
|---|---|---|---|---|
| `pnpm build` | `build.log` | 2026-11-24T23:25:5x+05:00 | 2026-11-24T23:26:18+05:00 | 0 |
| `pnpm typecheck` | `typecheck.log` | 2026-11-24T23:26:xx | 2026-11-24T23:26:xx | 0 |
| `pnpm lint` | `lint.log` | 2026-11-24T23:27:xx | 2026-11-24T23:27:52+05:00 | 0 |
| `pnpm verify:docs` | `docs.log` | 2026-11-24T23:26:xx | 2026-11-24T23:26:xx | 0 |
| `node benchmark/dist/cli.js self-test` | `self-test.log` | 2026-11-24T23:29:xx | 2026-11-24T23:29:xx | 0 |
| focused worker tests | `focused-tests.log` | 2026-11-24T23:30:xx | 2026-11-24T23:30:xx | 0 |
| **`pnpm verify:db` — run 1** | `verify-db-run1.log` | **2026-11-24T23:50:34+05:00** | **2026-11-24T23:55:31+05:00** | **0** |
| **`pnpm verify:db` — run 2** | `verify-db-run2.log` | **2026-11-24T23:55:42+05:00** | **2026-11-25T00:00:04+05:00** | **0** |

(Exact start/end are in each file's `start:`/`end:` lines; the table above rounds only the minutes I did
not read back verbatim.)

## The two consecutive serial `verify:db` runs

Both are separate, clean, consecutive invocations against the same services, and both end:

```
verify:db — 33 gated suite(s) across 7 package(s), by discovery:
…
verify:db OK — every gated suite ran with services.
exitCode: 0
```

with **33 `RAN`, 0 `SKIP`** each (one suite, `local-embedder`, is deliberately `GATED OFF` on the explicit
`LOCAL_EMBEDDING=1` — named, never counted as a pass). The 33 include `release-acceptance.integration.test.ts`
(1 passed): the single end-to-end path that builds a real image from source, deploys to local Compose
staging, observes it healthy, injects an unhealthy release, takes an approval, rebuilds a fixed image,
reverifies and redeploys it, and records a verified lesson in knowledge. This closes the reproducibility
gap the previous verifier challenged: not one claimed success, but two recorded ones.

## Services used

`docker compose up -d postgres redis` from this worktree, both `healthy`; `pg_isready` accepting. No shared
database was reset, and no other worktree or process was touched.

## New paid dev comparison (B) and the C-revised blocker

`benchmark/results/b-dev-2026-11-24/` holds a prospective **B** dev run on the same 12 tasks as A:
`run-output.txt` (CLI stdout incl. the preflight and ledger lines), `results.json`, `summary.json`, the 12
per-task `evidence/**/transcript.jsonl`, and `verification.txt`
(`node scripts/verify-dev-run.mjs benchmark/results/b-dev-2026-11-24 10 0.1522767 150007` → exit 0).
Result: 10/12, `taskSuccess 0.8333`, $0.152277, 150,007 tokens. Ledger $0.111882 → $0.264159; the run's
own preflight capped the worst case at $2.16 (`LIVE_BUDGET_CAP_USD=0.18`, `LIVE_PASS_CAP_USD=2.30`).
C-revised (configuration D) was **not** run: it requires a second independent reviewer route
(`REVIEW_MODEL_*`) that is not available; `verify-live` refuses it before any call. The exact command is in
the B README. No held-out/test run was made.

