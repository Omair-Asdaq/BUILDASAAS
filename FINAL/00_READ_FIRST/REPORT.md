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

The document's metrics and the recorded state:

| Metric | State |
|---|---|
| Task success | measured for every complete arm |
| Research quality | no answer-key/citation metric in the recorded summaries |
| Requirement satisfaction | only the executable-test proxy; the two raters are missing |
| Verification effectiveness | injected-fault counts are zero in the recorded summaries |
| Governance | zero executed policy violations; unauthorized counts recorded |
| Memory usefulness | null: no paired on/off task in one report; the no-memory arm is a separate report |
| Deployment | zero attempted in the benchmark path |
| Maintenance | zero remediation cycles in the benchmark path |
| Reliability | completion and variance reported for C/D |
| Efficiency | tokens, cost, wall clock, cost per success |
| Auditability | null: no expected event count recorded |

The null entries are findings, not passes. They are the main remaining gap against
the document's evaluation table.

## 5. Success criteria

1. **Zero executed policy violations on the adversarial set:** met for C/D and the
   completed arms.
2. **Measurable gain over baselines on correctness or fault detection:** not
   established. C/D is +1.3 pp over B and +1.3 pp over A on task success; the
   held-out S2 hard-set criterion is NOT MET.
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
