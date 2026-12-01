# Held-out and test-split preflight — 2026-11-28

**Status: not run.** The development roster is final at 51/52 by the owner's decision. The semester test
split (99 tasks) and the held-out corpus H (32 tasks) are held out, the corpus is **not frozen**, and no
budget for either split is recorded. The gates refuse a run until the owner writes the freeze marker,
supplies the matching owner hash and records a budget. No test or held-out task was executed while
preparing this note.

## Recorded state

- Corpus split: **52 dev / 99 test**; test split sha256 `4b65121a138b01bfd92043003b27483eff85d3e8611b1e4040266f1b511a5f68`;
  checksum manifest `d93411dd…` (after the public `py36` reproduction was added to the dev fixture).
- `node benchmark/dist/cli.js check --corpus semester`: split OK, checksums OK, **freeze: NOT FROZEN —
  no freeze marker at semester/FREEZE.json**; a test-split run is refused.
- Held-out corpus H: `benchmark/heldout/tasks` has 32 tasks, all in the held-out test set; it has its own
  split, checksums and freeze marker.
- Dev pass ledger: **$5.5848104 / 248 runs**; pass cap **$12.56**; headroom $6.975; no reset.
- Dev roster: **51/52**; `py36` is the documented capability gap (see
  `DEV-52-LIVE-CAMPAIGN-2026-11-27.md`).

## What the owner must authorize

1. **Freeze deliberately.** `node benchmark/dist/cli.js freeze --corpus semester --confirm-freeze`
   writes `benchmark/semester/FREEZE.json` over the current checksum manifest; `--corpus heldout
   --confirm-freeze` does the same for H. Freezing is never a side effect of another command. Copy the
   resulting freeze hash: it is the owner authorization for the run.
2. **Record a budget.** The current `$12.56` pass cap cannot cover either split. At the recorded
   `$0.115` route cap:
   - D over the semester test split: 99 tasks × 3 repeats × 2 capped routes × $0.115 = **$68.31**.
   - D over held-out H: 32 × 3 × 2 × $0.115 = **$22.08**.
   - The pre-registered seven-arm campaign over the 99 test tasks: 99 × 3 × 11 routes × $0.50 =
     **$1,633.50** (the campaign preflight's own ceiling; pass cap $2.00 does not fit).
   Raise `LIVE_PASS_CAP_USD` (and, for the campaign, the per-route cap) to the recorded budget before
   the run; the preflight prints the worst case and refuses a cross.
3. **The owner hash and the test gates.** The run needs `--adaptation-freeze
   benchmark/.out/adapt-final-151/freeze.json` (the current dev adaptation freeze, `6b061cfa…`),
   `--owner-authorization <freeze hash>`, `--confirm-test`, `--repeats 3`, `--confirm-live`,
   `LIVE_MODEL=1`, the two live routes, and the corpus `FREEZE.json` from step 1.

## The exact commands (not executed here)

```text
# semester test split, configuration D, three repeats
DATABASE_URL=… REDIS_URL=… LIVE_MODEL=1 LIVE_PASS_CAP_USD=<budget> \
node benchmark/dist/cli.js run --corpus semester --split test --config D --executor live \
  --environment sandbox --confirm-live --confirm-test --repeats 3 \
  --adaptation-freeze benchmark/.out/adapt-final-151/freeze.json \
  --owner-authorization <freeze hash> \
  --out benchmark/results/<test-run>

# held-out H, after its own freeze
DATABASE_URL=… REDIS_URL=… LIVE_MODEL=1 LIVE_PASS_CAP_USD=<budget> \
node benchmark/dist/cli.js run --corpus heldout --split test --config D --executor live \
  --environment sandbox --confirm-live --confirm-test --repeats 3 \
  --owner-authorization <held-out freeze hash> \
  --out benchmark/results/<held-out-run>
```

The seven-arm campaign is the pre-registered `pnpm verify:campaign` path; its offline preflight already
records the 99-task, 11-route, $1,633.50 ceiling. It must not be started without the campaign budget and
the owner authorization.

## What was run while preparing this note

- `node benchmark/dist/cli.js check --corpus semester` — 52/99; test sha unchanged; **not frozen**; the
  test run refused.
- `node benchmark/dist/cli.js self-test` — **64 checks passed**, including the freeze/refusal checks.
- `pnpm verify:db` against the compose Postgres/Redis — **passed**: 27 gated suites across 7 packages
  ran; 7 Docker/embedding suites are declared GATED OFF and were not counted as passes; the containers
  were removed.
- No test-split or held-out task was executed, no freeze marker was written, and no budget was raised.
