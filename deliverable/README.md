# An Orchestrated Agentic Engineering System — deliverable

This folder packages the implementation and the verified evidence for the proposal
`Agentic_Engineering_System_Proposal.docx` (Omair Asdaq, 23K0840).

The implementation is the repository root. This folder holds the evaluation evidence,
the report, and the commands that reproduce each result.

## Verified result set

| Arm | Split | Runs | Task success | Cost | Cost/success | State |
|---|---|---:|---:|---:|---:|---|
| C-revised (repo D) | test 99 x 3 | 297 | 58.92% | $3.9466 | $0.02255 | complete |
| F (extra, not a proposal arm) | test 99 x 3 | 297 | 58.25% | $4.0918 | $0.02365 | complete |
| no-memory | test 99 x 3 | 297 | 58.25% | $3.9566 | $0.02287 | complete |
| no-governance-gate | test 99 x 3 | 297 | 57.91% | $4.2878 | $0.02493 | complete |
| no-research | test 99 x 3 | 297 | 57.24% | $4.0732 | $0.02396 | complete |
| A | test 99 x 3 | in progress | — | — | — | running |
| B | test 99 x 3 | in progress | — | — | — | running |
| C-revised without independent reviewer | test 99 x 3 | blocked | — | — | — | live-path defect |

## Commands

The repository is a pnpm monorepo. Node >= 20 and pnpm >= 9 are required.

```bash
pnpm install
pnpm build
pnpm verify
```

A live benchmark run needs a model credential, the sandbox images, a frozen corpus,
the owner authorization, and a stated budget:

```bash
node benchmark/dist/cli.js run --corpus semester --split test --arm C-revised \
  --executor live --environment sandbox --confirm-live --confirm-test --repeats 3 \
  --adaptation-freeze benchmark/.out/adapt-final-151/freeze.json \
  --owner-authorization <freeze hash> --out benchmark/results/<run>
```

The four proposal ablations use `--arm C-revised --ablations <name>` with
`no-memory`, `no-independent-reviewer`, `no-governance-gate`, or `no-research`.
A and B use `--config A` and `--config B`.

## What is not complete

1. **A and B** are still running on the test split.
2. **C-revised without the independent reviewer** is blocked by a live-path wiring defect:
   the configuration and unit tests are correct, both compiled artifacts carry
   `allowNonIndependentReview`, but the live benchmark still records the old
   same-family refusal before the review stage.
3. **The two-rater requirement** has not been performed. The protocol and sheet are in
   `docs/proposal-pdf/`; two independent human raters are required.

## Reproduction notes

Every result carries the corpus checksum, the split, the freeze marker, the owner
authorization, the prompt and policy hashes, the model routes, the per-route cap, the
token ceiling, the timeout, and the seeds in its `results.json` and `summary.json`.
The contract is in `docs/VERIFYING.md`, `docs/EVALUATION-BENCHMARK.md`, and
`docs/proposal-pdf/TECHNICAL-REPORT.md`.
