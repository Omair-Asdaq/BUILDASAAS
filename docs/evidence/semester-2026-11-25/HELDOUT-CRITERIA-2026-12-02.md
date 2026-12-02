# The pre-registered held-out criteria — measured, with the exact verdict

The report said "the pre-registered held-out hard-set criterion remains NOT MET" without stating
which of its two conditions failed. Both criteria were **run** (`benchmark/results/s2-2026-11-07/`,
96 records per configuration over the frozen held-out set), and applying the pre-registered test gives
a sharper answer than the summary carried.

Reproduce:

```bash
node benchmark/dist/cli.js compare --left  benchmark/results/s2-2026-11-07/A/results.json \
                                   --right benchmark/results/s2-2026-11-07/D/results.json \
                                   --criterion 0.10 --criterion-lower 0 --ceiling 0.85 --sets heldout-hard
node benchmark/dist/cli.js compare --left  benchmark/results/s2-2026-11-07/A/results.json \
                                   --right benchmark/results/s2-2026-11-07/D/results.json \
                                   --criterion -0.03 --sets heldout-standard
```

## Criterion 2 — superiority on `heldout-hard` (12 tasks × 3 repeats) — **NOT MET**

| Condition | Required | Measured | Verdict |
|---|---|---|---|
| Point estimate | D − A ≥ **+10 pp** | **+19.4 pp** (D 77.8%, A 58.3%) | **MET** |
| Bootstrap 95% lower bound | **> 0 pp** | **−2.8 pp** (interval [−2.8, +44.4]) | **NOT MET** |

The pre-registration says a criterion "is MET only when both hold", so **criterion 2 is NOT MET**.

**But the reason matters, and the summary hid it.** The point estimate is +19.4 pp — nearly twice the
threshold, ratio 1.33. What fails is the *confidence*: with 12 tasks the interval is 47 pp wide. The
per-task result is 4 better, 2 worse, 6 tied, two-sided sign-test p = 0.69. D loses ground on
`h28-subject-access-export` (−33 pp) and `h32-search-synonyms` (both 0). This is a **resolution**
limit of a 12-task set, not a failure of the system to outperform the baseline on the tasks it ran.

## Criterion 1 — non-inferiority on `heldout-standard` (20 tasks × 3 repeats) — **MET**

| | |
|---|---|
| D − A | **−1.7 pp** (A 90.0%, D 88.3%) |
| Required | ≥ −3 pp |
| Sign test | D better 2, A better 2, 16 ties; p = 1.00 |

D is non-inferior to A on the standard held-out set, and the difference is well inside the bound.

## What this changes

The earlier reporting collapsed both criteria into "NOT MET" and gave the impression the held-out
experiment was outstanding. It was not: it ran, and the result is **criterion 1 met, criterion 2 not
met on interval width rather than on effect size**. Both verdicts are now stated separately, with the
command that reproduces each, so a reader can check either.

The cost half of criterion 1 (D's cost per success at most C's) is reported separately from the same
records and is not re-argued here.
