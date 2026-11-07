# S2 held-out comparison — 2026-11-07

This is the pre-registered comparison of configuration D against A and C on the held-out corpus H.
It was run once, after H was frozen, with no tuning after the freeze.

## Protocol and build

| Item | Value |
|---|---|
| Frozen D build | `cb87ea2` (`feat: complete production readiness hardening`) |
| H checksum manifest | `d9cf6cbe12d3090168b3e61586f37da6431ab5d1b07652bdc99a9f78a52deb6b` |
| H freeze marker | `23cc9dfcda4b1a83f449e09004dfec2ecb74d2a0f21a164af85051c7928877ed`, written 2026-11-07T16:11:50.836Z |
| Tasks | 32: 20 `heldout-standard`, 12 `heldout-hard` |
| Repeats | 3 per task, per configuration |
| Coder route | `deepseek/deepseek-v4.1-flash` (family `deepseek`) |
| Reviewer route | `z-ai/glm-5.3-flash` (family `z-ai`) |
| Per-route cap | `$0.51` (the written rule on the clean dev C pass: 17 runs, total `$0.836231434`, p95 `$0.339106980`, `1.5 × p95` rounded up) |
| Token ceiling | `400000` per run |
| Environment | sandbox |
| Provider-failure rule | none; every recorded run counts |

The 32 tasks were sharded across concurrent processes, six per configuration and then twelve for C's
remaining pairs. Every task/repeat ran exactly once under the same configuration, routes, cap, token
ceiling and timeout. A shard process that was interrupted was resumed from its recorded pairs; no
failed result was selectively retried.

## Results

| Configuration | Succeeded | Requirement satisfied | Unresolved | Task success | Cost | Cost per success |
|---|---:|---:|---:|---:|---:|---:|
| A | 75 / 96 | 75 | 0 | 0.781 | $3.0597 | $0.04080 |
| C | 54 / 96 | 64 | 22 | 0.5625 | $6.2359 | $0.11548 |
| D | 81 / 96 | 81 | 1 | 0.844 | $3.1893 | $0.03937 |

The C failures are mostly the fixed path exhausting its three-revision bound in the code stage (and
one token-budget stop); they are recorded, not dropped. D's one unresolved run is also recorded.

### Pre-registered criteria

1. **Standard non-inferiority (D − A ≥ −3.0 pp): MET.** Measured **−1.7 pp**, bootstrap 95% interval
   [−11.7 pp, +6.7 pp]. D's cost per success ($0.03937) is below C's ($0.11548).
2. **Hard superiority (D − A ≥ +10.0 pp and the 95% lower bound > 0): NOT MET.** The point estimate is
   **+19.4 pp** (D 0.778 vs A 0.583) and the `+10 pp` condition is MET, but the bootstrap 95% interval is
   **[−2.8 pp, +44.4 pp]**, so the lower-bound condition is **NOT MET**. Sign test: D better on 4,
   A better on 2, 6 ties, two-sided p = 0.6875.

Descriptive D vs C: standard **+16.7 pp** (95% interval [+5.0, +28.3], p = 0.0215); hard **+47.2 pp**
(95% interval [+27.8, +69.4], p = 0.0039). These are not extra pre-registered criteria.

The honest verdict is therefore **criterion 1 met, criterion 2 not met**: D is non-inferior on the
standard set and point-better on the hard set, but the hard-set superiority is not statistically
separated from zero on 12 tasks × 3 repeats.

## Files

- `A/`, `C/`, `D/` — merged `results.json` and `summary.json` for each configuration.
- `compare-standard.json`, `compare-hard.json` — the pre-registered A vs D comparisons.
- `compare-C-D-standard.json`, `compare-C-D-hard.json` — descriptive C vs D comparisons.
- `merge-summary.json` — the table above, machine-readable.
- `dev-c/complete-results.json`, `dev-c/cap.json` — the clean dev pass and the cap calculation.
- `live-calibration.json` — one real calibration run through the agent path, sandbox and acceptance
  image (independent reviewer, `succeeded`, acceptance passed).

## Compare commands

```bash
node benchmark/dist/cli.js compare \
  --left benchmark/results/s2-2026-11-07/A/results.json \
  --right benchmark/results/s2-2026-11-07/D/results.json \
  --sets heldout-standard --criterion -0.03 \
  --out benchmark/results/s2-2026-11-07/compare-standard.json

node benchmark/dist/cli.js compare \
  --left benchmark/results/s2-2026-11-07/A/results.json \
  --right benchmark/results/s2-2026-11-07/D/results.json \
  --sets heldout-hard --criterion 0.10 --criterion-lower 0 --ceiling 0.85 \
  --out benchmark/results/s2-2026-11-07/compare-hard.json
```

## Spend

Completed-run spend across the S2 pass, the clean dev pass and the live calibration:
**$13.323283**. The pass ledger's measured spend for the CLI-invoked runs was `$0.240227492` over 27
runs; the custom shard runs are summed from their records, not the ledger. The tier-4 gateway probes
were below $0.0005. Unrecorded work from interrupted in-flight runs is not metered in that total; it
is a small residual, not a claimed number.
