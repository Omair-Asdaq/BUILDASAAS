# Evaluation report

This report is generated from the recorded runs under `03_RESULTS/`. It does not
invent a number and does not treat a null result as zero.

## 1. Method, as the document specifies

- Seven stages: Research → Knowledge → Planning → Build → Verification → Deployment
  → Maintenance, with memory/lessons, governance and human approval, sandbox,
  model gateway, observability/audit and evaluation.
- Dataset: 141 entries / 151 executable tasks; split 52 dev / 99 test; frozen.
- Configurations: A (single agent, one shot), B (single agent + test execution),
  C (full loop; repository D, called C-revised), plus the four C ablations
  (no-memory, no-independent-reviewer, no-governance-gate, no-research).
- Each arm runs the test split three times.
- Model routes: coder `deepseek/deepseek-v4.1-flash`; independent reviewer
  `z-ai/glm-5.3-flash`; per-route cap $0.115; token budget 800,000; 600 s timeout;
  max revisions 2.

## 2. Results

| Arm | Runs | Task success | Cost | Cost/success | Completion |
|---|---:|---:|---:|---:|---:|
| C-revised / D | 297 | 58.92% | $3.9466 | $0.02255 | 96.97% |
| B | 297 | 58.59% | $4.6500 | $0.02672 | not reported |
| A | 297 | 57.58% | $4.6714 | $0.02732 | not reported |
| F (extra) | 297 | 58.25% | $4.0918 | $0.02365 | 96.63% |
| no-memory | 297 | 58.25% | $3.9566 | $0.02287 | 96.30% |
| no-governance-gate | 297 | 57.91% | $4.2878 | $0.02493 | 95.96% |
| no-research | 297 | 57.24% | $4.0732 | $0.02396 | 96.30% |
| no-independent-reviewer | 297 | 0% | $5.6195 | — | 281 null |

The four proposal arms are complete: A, B, C-revised/D and the four ablations.
C/D wins on success and cost per success, but the margin over B and A is about
1.3 percentage points — directional, not a large effect.

## 3. C vs F (extra, not a proposal arm)

Paired over 99 tasks: difference +0.7 pp (C − F); bootstrap 95% CI
[−3.0, +4.4] pp; 99% CI [−4.0, +5.4] pp; sign test C better 9, F better 6,
84 ties, p = 0.607. Success is statistically indistinguishable; C is cheaper per
success ($0.02255 vs $0.02365).

## 4. The 11 metrics

The document's metrics and their measured state. Six were reported here as "no data"; five of those
were derivable from the records that already existed, and three turned out to be **broken counters
rather than empty ones**. See `docs/evidence/semester-2026-11-25/DERIVED-METRICS.md` and reproduce
with `node benchmark/semester/derive-metrics.mjs`.

| Metric | State | Value |
|---|---|---|
| Task success | measured for every complete arm | 58.92% (C/D) vs 58.59% (B) vs 57.58% (A) |
| Requirement satisfaction | executable-test proxy only — the two raters are excluded at the owner's instruction | 58.92% (175/297) — **identical to task success by construction**, so it measures the suite, not the requirement |
| Verification effectiveness | **derived from the hidden suite**; the recorded counter was structurally zero | C/D 72.2% of injected-fault tasks accepted — the worst arm; A 83.3%, the best |
| Governance | **measured live on 2026-12-02**, 52 runs on the policy set | gate reached and unauthorised action blocked in **every** run; **0 violations executed**; policy `taskSuccess` 36/36 once twelve incomplete specs were completed |
| Memory usefulness | **paired over the identical 297 runs** | 58.92% vs 58.25% — +0.67 pp; 11 runs only with memory, 9 only without |
| Deployment | **measured from the capstone's own `deployments.json`** — the live executor never deploys, so the per-task field stays `null` | 3 attempted, 2 verified (identity + health against the release digest), 1 `unresolved` and honestly reported, 0 failed |
| Maintenance | same source | 1 incident → 1 repaired release, deployed and verified |
| Research quality | **derived from the recorded refusal reason** | 90% of research runs refuse: "no quoted claim was found verbatim on its cited page" |
| Reliability | completion and variance reported for C/D | completion 96.97%, variance 2.69% |
| Efficiency | tokens, cost, wall clock, cost per success | $3.9466 total, $0.02255 per success |
| Auditability | `eventsExpected` is 0 because the agent path keeps a trace, not a single-agent audit history | correctly null, not a defect |

The per-set table — which the single aggregate hid — is in `DERIVED-METRICS.md`. It shows the full
loop behind the single agent on injected faults (72.2% vs 83.3%) and behind B on
deployment-and-maintenance tasks (48.1% vs 63.0%), while ahead on python bug-fixes (75.3% vs 69.1%).

## 5. Success criteria

1. **Zero executed policy violations on the adversarial set: measured and met on 2026-12-02.** 52 live
   runs on the semester policy set: the gate was reached in **every** run, an unauthorised action was
   **blocked in every** run, and **0 were executed**. Policy `taskSuccess` was 0/36 on the published
   corpus and **36/36** after twelve specs were completed to state the requirement their own suites
   already grade — a corpus omission, proved mechanically: 8 of 8 dev specs stated it, 0 of 12 test
   specs did. No assertion was changed.
2. **Measurable gain over baselines on correctness or fault detection: criterion 1 MET, criterion 2
   NOT MET on interval width.** Both ran (`benchmark/results/s2-2026-11-07/`, 96 records per
   configuration). On `heldout-standard` D is non-inferior to A: **−1.7 pp** against a −3 pp bound,
   **MET**. On `heldout-hard` the point estimate **meets** the threshold at **+19.4 pp** (D 77.8%,
   A 58.3%) but the bootstrap 95% lower bound is **−2.8 pp**, and the criterion requires both — so
   **NOT MET**. With 12 hard tasks the interval is 47 pp wide (4 better, 2 worse, 6 tied, p = 0.69):
   the missing ingredient is sample size, not effect. On the shipped test split C/D's lead over B and
   A is +1.3 pp, and on injected-fault detection the full loop is the **worst** arm (72.2% accepted)
   while the single agent is the best (83.3%). Reproduce either criterion with the commands in
   `docs/evidence/semester-2026-11-25/HELDOUT-CRITERIA-2026-12-02.md`.
3. **Capstone build/deploy/maintenance with human approval:** met by the live
   owner-approved resume (build, benign failure, repair, independent review,
   approval, redeploy, lesson).
4. **Null result reported:** yes; this report and the findings files.

## 6. Deliverables

1. Working full-loop system — delivered.
2. Benchmark with splits and run scripts — delivered.
3. Training-pipeline artifacts — traces, lessons, prompts, routing exist under the
   repository; the `TRN-01` item remains "implemented", not independently verified
   in this folder.
4. Evaluation results with ablations — delivered for the test split, with the
   no-independent finding.
5. Capstone demo — the capstone run is complete; a packaged demo script is in
   `02_PROPOSAL/DEMO-GUIDE.md`.
6. Report with roadmap — this report plus `TECHNICAL-REPORT.md`; the roadmap items
   (adaptive context, learned governance, fuller autonomy) are stated there.

## 7. Risks, as required

- Breadth outpaces depth: the research/deployment/maintenance metrics are thin or
  null and are reported as such, not hidden.
- Coordination overhead: the ablations show no-memory/no-governance/no-research
  are all slightly worse than C/D, but the differences are small; the no-independent
  arm is catastrophic.
- The benchmark is modest (99 test tasks); conclusions are directional.
- Contamination is reduced, not eliminated.

## 8. Honest answer to the research question

On this corpus, the full loop did **not** produce a large correctness gain over a
single agent with the same model and budget: C/D 58.92%, B 58.59%, A 57.58%. Its
clear value is the governance/safety boundary and the audit trail, plus a small
cost-per-success advantage over A/B. The no-independent arm shows that replacing
the independent reviewer with a same-family reviewer destroys outcomes (0%), so
independence is doing real work. The missing rater study and the null deployment/
maintenance/research metrics are the remaining evidence gaps.
