# Frozen semester test split — 2026-11-28

The owner's `/goal run the benchmark` authorised the frozen held-out measurement. The corpus was frozen
deliberately and the 99-task test split ran with configuration D, three repeats.

- **Freeze:** `benchmark/semester/FREEZE.json` over checksum manifest
  `d93411dd62fe850f94d0124ea24379501faeaa48c630589d5697cea2745b530a`; test split
  `4b65121a138b01bfd92043003b27483eff85d3e8611b1e4040266f1b511a5f68`.
- **Owner authorisation:** the final adaptation freeze `6b061cfa2cb2c9a6bd9345026d69b9a74cc36c78e76edc5fc5fc1d3040b133ea`;
  `--confirm-test`, `--repeats 3`, `--adaptation-freeze benchmark/.out/adapt-final-151/freeze.json`,
  `--owner-authorization <that hash>`.
- **Configuration:** D, live executor, router@2, `deepseek/deepseek-v4.1-flash` coder +
  `z-ai/glm-5.3-flash` independent reviewer, `buildasaas-semester-python:3.12`, 24,576 per-completion
  ceiling, `$0.115` per-route cap, pass cap `$73.90` (the exact worst case
  `99 × 3 repeats × 2 routes × $0.115 = $68.31` plus the $5.5848104 ledger).

## Result

| Metric | Value |
|---|---|
| Runs | **297** (99 tasks × 3 repeats) |
| `taskSuccess` | **0.5892255892255892** (175 / 297) |
| `requirementSatisfaction` | 0.5892255892255892 |
| `reliability.completionRate` | **0.9696969696969697** |
| `reliability.outcomeVariance` | 0.026936026936026942 |
| `efficiency.costUsd` | **$3.9466375** |
| `efficiency.costPerSuccessUsd` | $0.022552214285714287 |
| `efficiency.tokens` | 4,909,583 |
| `efficiency.wallClockMs` | 26,162,858 (≈7 h 16 m) |
| Null results | 9 (reported, not dropped) |

The run stayed well inside the `$73.90` pass cap. Ledger after: **$9.5314479 / 545 runs**; no reset.

## Evidence

- `benchmark/results/semester-test-2026-11-28/summary.json` — the metrics above and the per-repeat series.
- `benchmark/results/semester-test-2026-11-28/results.json` — all 297 records.
- `benchmark/results/semester-test-2026-11-28/results.partial.jsonl` — the incremental records.
- `benchmark/semester/FREEZE.json` — the deliberate test-split freeze marker.
- The 297 run workspaces are under `benchmark/.out/test-runs/runs/` (gitignored, preserved locally).

The dev roster remains final at 51/52. The **held-out corpus H (32 tasks)** is a separate held-out
corpus and was **not** run; it needs its own freeze marker and a budget. The seven-arm campaign was not
run.
