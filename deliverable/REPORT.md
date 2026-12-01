# Evaluation report — current, evidence-backed

Date: 2026-11-30. This report is generated from the recorded runs, not from prose.

## Protocol

- Corpus: semester corpus, 141 entries / 151 executable tasks; split 52 dev / 99 test.
- Test evaluation: every arm runs the frozen test split 99 tasks x 3 repeats.
- Frozen artifacts: test split checksum, manifest, adaptation freeze, owner authorization.
- Model routes: coder `deepseek/deepseek-v4.1-flash`; independent reviewer
  `z-ai/glm-5.3-flash`; per-route cap $0.115; token budget 800,000; request timeout 600 s;
  max revisions 2.
- Proposal C is the repository's configuration D (`C-revised`); the legacy fixed mesh is
  not the proposal's C.

## Completed arms

| Arm | Runs | Task success | Requirement satisfaction | Cost | Cost/success | Completion |
|---|---:|---:|---:|---:|---:|---:|
| C-revised / D | 297 | 58.92% | 58.92% | $3.9466 | $0.02255 | 96.97% |
| no-memory | 297 | 58.25% | 58.25% | $3.9566 | $0.02287 | 96.30% |
| no-governance-gate | 297 | 57.91% | 57.91% | $4.2878 | $0.02493 | 95.96% |
| no-research | 297 | 57.24% | 57.24% | $4.0732 | $0.02396 | 96.30% |
| F (extra) | 297 | 58.25% | 58.25% | $4.0918 | $0.02365 | 96.63% |

All completed arms record zero executed policy violations. The C-revised test run
records a 96.97% completion rate and nine null results, reported rather than dropped.

## Statistical comparison, C vs F

Paired over the 99 tasks, 3 repeats: C 58.92%, F 58.25%;
difference +0.7 pp (C - F); bootstrap 95% CI [-3.0, +4.4] pp; 99% CI [-4.0, +5.4] pp;
sign test C better on 9 tasks, F on 6, 84 ties, p = 0.607. The success difference is not
statistically distinguishable. C is the cheaper arm: $0.02255 vs $0.02365 per success.

## Metrics with no data

The completed C-revised summary reports no data for memory usefulness, deployment,
remediation, agent step/tool counts, and auditability. These are findings, not zeros:
the live benchmark path did not exercise those subsystems. They remain open against the
proposal's 11-metric table.

## Held-out historical evidence (not this campaign)

The repository's earlier S2/H run (32 held-out tasks x 3): A 78.1%, legacy fixed mesh
56.25%, D/C-revised 84.4%. Criterion 1 (standard non-inferiority) MET; criterion 2
(hard-set superiority) NOT MET (point +19.4 pp, CI [-2.8, +44.4]).

## Open blockers

1. A and B on the test split are still running.
2. The no-independent-reviewer ablation is blocked by a live-path wiring defect; it is
   not a valid result and must not be reported as one.
3. The two-rater requirement is not performed; two independent human raters are required.
4. The final reproduction package must be regenerated after (1)-(3).

No claim in this report is inferred from an unrecorded run.
