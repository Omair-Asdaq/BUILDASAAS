# Pre-registration: extending `heldout-hard` to resolve criterion 2

**Status: not yet run. This document must be committed before any new task is authored or any new run
is made.** It exists because criterion 2 on the current 12-task set is NOT MET on its interval
condition, and the arithmetic says no amount of re-running can change that.

Written 2026-12-02, after §1's measurement and before any task below it is written or executed.

## 1. Why the current criterion 2 is NOT MET, and why it cannot be fixed by re-running

The registered criterion (docs/EVALUATION-BENCHMARK.md, "Pre-registered: configuration D on the
held-out set") requires both: D − A ≥ +10 pp **and** the bootstrap 95% lower bound of D − A above 0.

Measured on the frozen 12-task set (`benchmark/results/s2-2026-11-07/`, 96 records per arm):

| | |
|---|---|
| D − A point estimate | **+19.4 pp** (D 77.8%, A 58.3%) — **meets** the +10 pp threshold |
| Bootstrap 95% lower bound | **−2.8 pp** — **fails** the > 0 condition |
| Per-task differences | 0, +33, −33, 0, +67, 0, +100, −33, +100, 0, 0, 0 |
| Sign test | D better 4, A better 2, 6 ties; p = 0.69 |

The interval is wide because the tasks genuinely differ, not because three repeats measure each badly.
Decomposing the observed 46 pp SD across tasks: binomial sampling noise accounts for **14.6%** of the
variance, leaving a true between-task SD of **42.5 pp**. Projecting the lower bound at higher repeat
counts, holding each task's observed rate fixed as its true rate (the most favourable honest
assumption):

| Repeats per task | Projected 95% lower bound | Records | Cost at $0.0319/record |
|---:|---:|---:|---:|
| 3 (actual) | −5.6 pp | 72 | $2.30 |
| 6 | −4.2 pp | 144 | $4.59 |
| 20 | −3.8 pp | 480 | $15.31 |

Repeats do not move it. The criterion needs more **independent tasks**: at the measured SD and effect
size, `n ≈ (1.96 × 42.5 / 19.4)² ≈ 19` tasks would put the lower bound at zero, and ~22–24 gives
margin.

## 2. What this registers

**Criterion 2-extended, on `heldout-hard-extended` (24 tasks, 3 repeats each, A and D):**
D − A is at least **+10 percentage points**, and the bootstrap 95% lower bound of D − A is above zero.
Reported MET, NOT MET or NOT MEASURABLE exactly as the original criterion is, by the same command:

```bash
node benchmark/dist/cli.js compare --left <A> --right <D> \
  --criterion 0.10 --criterion-lower 0 --ceiling 0.85 --sets heldout-hard-extended
```

**This is a new, separately registered test. It does not retroactively satisfy the original criterion
2, which remains NOT MET on its own 12 tasks.** Reporting criterion 2-extended as "criterion 2 MET"
would be registering a hypothesis after seeing the data, and is forbidden here.

## 3. Rules that keep the extension honest

1. **The twelve existing tasks are untouched.** They keep their results; they are not re-tuned.
2. **The twelve new tasks are authored against the set's written definition only** — at least 5 changed
   source files in a repository of at least 8, an interface crossing module boundaries, and either an
   ambiguity settled only by the repository's documents or a rule a literal reading of the brief would
   break (`docs/EVALUATION-BENCHMARK.md`). They are **not** chosen or tuned by which arm wins.
3. **Each new task must be proven discriminating before it joins the set**:
   `node benchmark/dist/cli.js discriminate --corpus heldout` must report it as discriminating (the
   hidden suite fails on the pristine snapshot, passes with the shipped reference).
4. **The extended corpus is frozen before the first scored run**, with its own `FREEZE.json` and
   checksum manifest, and the run needs the owner's confirmation on the command line.
5. **Both arms run on the same 24 tasks, at the same cap and budget**, exactly as the original did.
6. **The result is reported whatever it is.** If the lower bound is still not above zero, criterion
   2-extended is NOT MET and that is the answer; the set is not extended again.

## 4. What it costs

| Item | Estimate |
|---|---|
| 12 new hard tasks, ~24 files each | ~290 files |
| 24 tasks × 3 repeats × 2 arms = 144 records | 144 × $0.0319 ≈ **$4.60** |
| Already spent of the owner's authorisation | $4.18 of $7.10 |

So the extension needs roughly **$4.60 more**, total ≈ $8.80. It cannot be funded from the existing
ceiling, and it cannot be shrunk to 1 or 2 repeats without weakening the test this document exists to
make honest.

## 5. What this does not fix

The human-rater requirement stays excluded by the owner's instruction. Every other metric stays as
measured in `FINAL/00_READ_FIRST/REPORT.md`.
