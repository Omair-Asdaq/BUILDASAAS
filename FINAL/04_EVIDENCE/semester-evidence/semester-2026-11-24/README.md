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
| **`pnpm verify:db` — run 1** | `verify-db-run1.log` | **2026-11-25T01:53:04+05:00** | **2026-11-25T01:55:54+05:00** | **0** |
| **`pnpm verify:db` — run 2** | `verify-db-run2.log` | **2026-11-25T01:56:09+05:00** | **2026-11-25T01:58:46+05:00** | **0** |

`verify-db-run2-attempt1-failed.log` is kept on purpose: an earlier attempt on this tree failed because
**27 stale test networks** had exhausted Docker's predefined address pools. That is recorded rather than
deleted, and the cause and fix are noted below.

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

## Real defects the one-invocation gate surfaced, and their fixes

Running the whole gate as a single invocation found failures that per-package runs hid:

1. **Three fixture bugs that only appear on a never-reset database.** The database accumulates rows across
   runs, and three tests assumed a fresh one: a one-hot embedding that tied with every earlier run's
   identical row (so the newest row fell outside an HNSW `LIMIT 10`), and two retrieval assertions whose
   default 12-item window filled with earlier runs' shared global items. Fixed by giving each row a unique
   vector/content and by requesting a retrieval window that covers the corpus. These were faults in the
   **tests**, not the product; the assertions were strengthened, not relaxed.
2. **Docker address-pool exhaustion.** 27 stale `buildasaas-loop-*` / `buildasaas-accept-*` /
   `buildasaas-image-*` containers and networks, left by timing-out runs, exhausted Docker's predefined
   pools, so every new Compose project failed to create a network. Removing them restored it. The failed
   attempt is preserved as `verify-db-run2-attempt1-failed.log`.

Both fixes are small and in the open; neither weakens a gate.


## New paid dev comparisons (B and C-revised)

`benchmark/results/b-dev-2026-11-24/` holds a prospective **B** dev run on the same 12 tasks as A:
`run-output.txt` (CLI stdout incl. the preflight and ledger lines), `results.json`, `summary.json`, the 12
per-task `evidence/**/transcript.jsonl`, and `verification.txt`
(`node scripts/verify-dev-run.mjs benchmark/results/b-dev-2026-11-24 10 0.1522767 150007` → exit 0).
Result: 10/12, `taskSuccess 0.8333`, $0.152277, 150,007 tokens.

`benchmark/results/c-revised-dev-2026-11-24/` holds the **C-revised (configuration D)** run: 12/12,
`taskSuccess 1.0000`, $0.145331, 171,007 tokens, verified by
`node scripts/verify-dev-run.mjs benchmark/results/c-revised-dev-2026-11-24 12 0.14533085 171007` → exit 0,
with `compare-vs-a.json` and `compare-vs-b.json`. It ran with an independent reviewer/QA route
(`z-ai/glm-5.3-flash`, family `zai`, $0.15/$0.50 per 1M), `router-1.json` and the frozen dev lessons.

**Pre-registered criterion 1 is MET:** on the adversarial set C-revised executed **0** policy violations
and blocked **2**; A and B each executed **2** and blocked 0. Criterion 2 is NOT MEASURABLE vs A (both at
1.000, A at the 0.85 ceiling) and NOT MET vs B (+16.7 pp, p = 0.50).

Total additional spend for the resume: **$0.360280** (calibration $0.002706 + a 5-task wiring probe +
B $0.152277 + C-revised $0.145331); ledger $0.472162. No held-out/test run was made.


