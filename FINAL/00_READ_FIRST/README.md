# FINAL — An Orchestrated Agentic Engineering System

Portable package for the proposal `Agentic_Engineering_System_Proposal.docx`
(Omair Asdaq, 23K0840).

## What is here

```
FINAL/
  00_READ_FIRST/      README, STATUS, REPORT
  01_COMMANDS/        runnable commands as .txt (quickstart, benchmark, verify, reproduce)
  02_PROPOSAL/        the docx, its extracted text, requirements, traceability,
                      technical report, rater protocol and sheet, demo guide
  03_RESULTS/         every recorded result (summary.json / results.json / partial)
  03_RESULTS/superseded/  invalid or replaced runs, kept for honesty
  04_EVIDENCE/        corpus freeze, split, checksums, adaptation freeze, evidence docs
  05_SOURCE/          BUILDASAAS-source.zip — the working tree
  CHECKSUMS.txt       SHA-256 of the packaged files
```

## Verified result set (test split, 99 tasks × 3 repeats)

| Arm | Task success | Cost | Cost/success | State |
|---|---:|---:|---:|---|
| C-revised (repo D) | 58.92% | $3.9466 | $0.02255 | complete |
| B (single agent + tests) | 58.59% | $4.6500 | $0.02672 | complete |
| A (single agent, one shot) | 57.58% | $4.6714 | $0.02732 | complete |
| F (extra loop, not a proposal arm) | 58.25% | $4.0918 | $0.02365 | complete |
| no-memory | 58.25% | $3.9566 | $0.02287 | complete |
| no-governance-gate | 57.91% | $4.2878 | $0.02493 | complete |
| no-research | 57.24% | $4.0732 | $0.02396 | complete |
| no-independent-reviewer | **0%** | $5.6195 | — | complete, 281/297 null |

C/D wins on both success and cost per success, but narrowly over B and A. The
no-independent arm is a valid run after the guard fix and fails almost completely:
223 no-progress, the rest revision-bound, cost-cap or empty replies.

## What is not complete

- The **two-rater requirement** has not been performed. Two independent humans
  must fill `02_PROPOSAL/RATER-SHEET.template.json` under the protocol.
- The proposal's other metrics with no data: research quality, verification/fault
  detection, memory usefulness, deployment, maintenance, auditability. The
  recorded summaries mark them null/zero; they are findings, not successes.
- Success criterion 2 (measurable gain over baselines) is not established: C/D's
  advantage over A/B is small, and the earlier held-out S2 hard-set criterion
  remains NOT MET.
- The historical held-out H result is in `04_EVIDENCE`; it is not this campaign.

## Quick start

Open `01_COMMANDS/QUICKSTART.txt`. The offline verification path needs only
Node 20+, pnpm 9+ and Docker:

```bash
pnpm install
pnpm build
pnpm verify
```

Live benchmark runs need a model credential, the sandbox images, the frozen
corpus, the owner authorization and a stated budget. The exact commands are in
`01_COMMANDS/BENCHMARK_RUNS.txt`; do not change the freeze or the budget.
