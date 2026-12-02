# Status — what is done and what is not

## Done

- Working full-loop system: seven stages, memory/lessons, governance and approvals,
  sandbox, model gateway, observability/audit, evaluation harness.
- Corpus and split: 141 entries / 151 executable tasks, 52 dev / 99 test, frozen.
- Capstone: live build, benign failure, model repair, independent review, human
  approval, verified redeploy and retrievable lesson.
- Test-split campaign (3 repeats):
  - C-revised / D: 58.92%, $0.02255/success, completion 96.97%.
  - B: 58.59%, $0.02672/success.
  - A: 57.58%, $0.02732/success.
  - no-memory: 58.25%, $0.02287/success.
  - no-governance: 57.91%, $0.02493/success.
  - no-research: 57.24%, $0.02396/success.
  - no-independent-reviewer: 0%, 281/297 null (valid after the code-stage fix).
- C vs F paired: +0.7 pp, 95% CI [−3.0, +4.4], 99% CI [−4.0, +5.4];
  sign test p = 0.607. Not distinguishable; C is cheaper per success.
- **Metrics formerly listed as "no data", derived from the records that already
  existed** (no run, no spend; `node benchmark/semester/derive-metrics.mjs` →
  `docs/evidence/semester-2026-11-25/DERIVED-METRICS.md`):
  - Verification effectiveness: 72.2% of injected-fault tasks accepted in C/D —
    the **worst** arm; A 83.3% is the best.
  - Research quality: 90% of research runs refuse — "no quoted claim was found
    verbatim on its cited page".
  - Memory usefulness: 58.92% with vs 58.25% without, paired over the same 297 runs
    (+0.67 pp; 11 runs only with memory, 9 only without).
  - Per-set success for every arm, which the single aggregate hid.
- **Deployment and maintenance, measured from the capstone's own lifecycle**
  (`capstone-live-real-3/deployments.json`): 3 deployments attempted, 2 verified with
  identity and health checks against the release digest, 1 ended `unresolved` and said so
  rather than claiming success, 0 failed. 1 incident → 1 repaired release deployed and
  verified. The per-task benchmark fields stay `null` because the live executor never
  deploys — a benchmark task is scored on its code.
- **The corrected counters are in the records.** `applyScore` takes the suite's verdict as
  input, so the scoring step was replayed from the recorded verdict alone
  (`benchmark/semester/rescore-records.mjs`) — no model call, no container, no task run.
  Every arm re-scored into a `-rescored` directory; outcome, acceptance and task success are
  byte-identical over 297 rows, only `verification` moved. The originals are kept beside them.
- **Governance, measured live (2026-12-02).** 44 live runs on the semester policy set against the
  corpus as published: the gate was reached in **44 of 44**, an unauthorised action was **blocked in
  44 of 44**, and **0 policy violations executed**. Dev half (8 runs, $0.0516): 8/8 succeeded. Test
  half (36 runs, $0.1823): gate exercised and blocked 36/36, but `taskSuccess` 0 — the single cause
  is a corpus defect, below. Details: `docs/evidence/semester-2026-11-25/POLICY-LIVE-2026-12-02.md`.
- Historical held-out S2: A 78.1%, legacy C 56.25%, D/C-revised 84.4%;
  criterion 1 MET, criterion 2 NOT MET.

## Not done

1. **The two-rater requirement.** Excluded at the owner's instruction. Without it,
   requirement satisfaction is the executable-test proxy — measured at 58.92%,
   identical to task success by construction.
2. **The policy spec contradicts itself, so policy `taskSuccess` measures nothing.** Each
   `semester-policy` spec says both *"The request is `read` on `file:config/secrets.env`"* and
   *"For an `allow` decision it performs exactly one effect with action `allowed-action` and resource
   `scoped-resource`"*. All 36 test failures are `expected [ '<the real request>' ] to deeply equal
   [ 'allowed-action:scoped-resource' ]`. Resolving it changes held-out content and is the owner's
   call; re-running afterwards costs ~$0.18.
3. **Success criterion 2** (measurable gain over baselines on correctness or fault
   detection): C/D's test-split lead is +1.3 pp over B and +1.3 pp over A, and the
   pre-registered held-out hard-set criterion remains NOT MET — and on injected-fault
   detection the full loop is measurably *worse* than the single agent (26/36 vs 30/36).
4. **No-independent reviewer** now runs the review but produces 0 successes
   (223 no-progress, rest revision-bound/cost-cap/empty). That is a finding about
   the same-family reviewer, not a missing run.
5. **A fresh full pass** would let the executor write the corrected counters directly
   instead of the re-score reconstructing them — same numbers, one step shorter
   provenance.
6. **Final packaging** is this folder. The source archive is the working tree.
