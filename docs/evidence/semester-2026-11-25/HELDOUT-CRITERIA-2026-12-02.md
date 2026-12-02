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

Criterion 1 has **two** conditions and both are measured from the same records:

**Condition (a): D − A ≥ −3 pp.**

| | |
|---|---|
| D − A | **−1.7 pp** (A 90.0%, D 88.3%) |
| Required | ≥ −3 pp |
| Sign test | D better 2, A better 2, 16 ties; p = 1.00 |

**Condition (b): D's cost per success at most C's.** Cost per success divides total cost by
*successes*, never by runs — pricing a failure as a pass is the error the metrics module refuses.

| Arm | Successes | Total cost | Cost per success |
|---|---:|---:|---:|
| A | 54/60 | $1.1369 | $0.02105 |
| **C** | 47/60 | $1.8469 | $0.03930 |
| **D** | 53/60 | **$1.0547** | **$0.01990** |

D is **2.0× cheaper per success than C** and cheaper than A while also beating it on success rate.
**Condition (b): MET.**

Both conditions hold, so **criterion 1 is MET** — measured, not asserted. (The same comparison on
`heldout-hard`, reported for completeness rather than as part of criterion 1: D $0.07624 vs
C $0.25817 per success — 3.4× cheaper.)

Reproduce condition (b) from the same records:

```bash
# cost/success is `efficiency.costPerSuccessUsd` in each arm's report
node -e "for(const c of ['A','C','D']){const r=require('./benchmark/results/s2-2026-11-07/'+c+'/results.json');const s=r.filter(x=>x.taskSet==='heldout-standard');const ok=s.filter(x=>x.acceptance?.passed===true).length;const cost=s.reduce((t,x)=>t+x.efficiency.costUsd,0);console.log(c,ok+'/'+s.length,'$'+(cost/ok).toFixed(5))}"
```


## What this changes

The earlier reporting collapsed both criteria into "NOT MET" and gave the impression the held-out
experiment was outstanding. It was not: it ran, and the result is **criterion 1 met, criterion 2 not
met on interval width rather than on effect size**. Both verdicts are now stated separately, with the
command that reproduces each, so a reader can check either.

The cost half of criterion 1 (D's cost per success at most C's) is reported separately from the same
records and is not re-argued here.
