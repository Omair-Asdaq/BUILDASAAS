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
- Zero executed policy violations in C/D and the completed arms.
- Historical held-out S2: A 78.1%, legacy C 56.25%, D/C-revised 84.4%;
  criterion 1 MET, criterion 2 NOT MET.

## Not done

1. **The two-rater requirement.** The protocol and sheet exist; two independent
   people must rate. Without them the requirement-satisfaction metric is only the
   executable-test proxy.
2. **Metrics with no data:** research quality (answer key/citations), verification
   effectiveness (injected-fault counts), memory usefulness (paired on/off),
   deployment, maintenance, auditability. The recorded findings say "no data";
   they are not proof of zero.
3. **Success criterion 2** (measurable gain over baselines on correctness or fault
   detection): C/D's test-split lead is +1.3 pp over B and +1.3 pp over A, and the
   pre-registered held-out hard-set criterion remains NOT MET. The honest answer to
   the research question is: the full loop did not show a large correctness gain;
   its clear value is governance/safety and the audit trail, plus a small cost
   advantage per success over A/B.
4. **No-independent reviewer** now runs the review but produces 0 successes
   (223 no-progress, rest revision-bound/cost-cap/empty). That is a finding about
   the same-family reviewer, not a missing run.
5. **Final packaging** is this folder. The source archive is the working tree.
