# Configuration E: one coding agent with a mandatory final audit

Configuration E is a single coding agent that iterates on a task, runs its own code and tests inside the
sandbox, and may declare itself done. It is **not** C's multi-agent developer mesh: there is exactly one
agent that writes code. What makes E different is that every completion path is gated, in runtime code,
by a mandatory final audit performed by a **separate auditor role** that never writes code.

The gate is not a prompt instruction. The coder may say `"done": true`; the runtime runs the audit; and
only a well-formed `APPROVE` with evidence for all ten questions can turn that declaration into a
completion. A rejection returns the work to the same coding agent. An exhausted retry budget ends the
run `unresolved` — never automatically accepted.

## Standalone baseline F

Configuration F runs the same planner, coding and sandbox-check loop with the same policy gate and
revision bound, but has no independent auditor. The coder's declaration of completion, or passing
checks, ends its loop; a declaration can therefore end the loop even if checks failed. The separate
hidden acceptance scorer still measures the resulting workspace. E and F share the same per-run total
token budget; E's audit consumes that budget. The existing USD limit is per route, so a two-route E
run has a larger worst-case dollar allowance than F even when the route caps are equal. Equal dollar
budgets require a shared per-run dollar cap, which the current harness does not provide.

The same audit contract is reused by configuration G, which gates configuration D's completed adaptive
path rather than a single coder: see [CONFIG-G-ADAPTIVE-FINAL-AUDIT.md](./CONFIG-G-ADAPTIVE-FINAL-AUDIT.md).

## Where it lives

| Path | What it is |
|---|---|
| `packages/runtime/src/final-audit.ts` | the audit contract: the ten questions, strict parsing, deterministic evaluation and the fail-closed rules |
| `packages/runtime/src/single-agent-audit.ts` | the single coder's bounded revision loop, its sandbox checks and the mandatory audit on every completion path |
| `benchmark/src/configurations.ts` | configuration E resolves as one agent, test execution, governance gate on, `finalAudit: true`, no ablations |
| `benchmark/src/live-executor.ts` | wires E to the live gateway, the policy authorizer, the sandbox runner, the trace and a durable audit history |
| `benchmark/src/live-executor.test.ts`, `configurations.test.ts` | non-regression tests for the gate and the configuration |
| `packages/runtime/src/final-audit.test.ts`, `single-agent-audit.test.ts` | the fail-closed conformance suite |

## The ten mandatory questions

Every audit must answer all ten. An answer that is not applicable must say so and give a justified
reason. An applicable answer must cite at least one evidence reference, and the runtime rejects a
question whose answer cites none of the references that question requires.

| Question | What it must establish | Required evidence |
|---|---|---|
| `acceptance-criteria` | every criterion is met, mapped to the change or check that proves it | `spec` |
| `changed-files-and-scope` | which files changed, the diff, and that the change is in scope | `file:…` or `diff` |
| `test-evidence` | the real commands, exit codes and output; an absent command is not a pass | `check:…` |
| `behavior-and-edge-cases` | the behaviours and negative/edge cases actually tested | `check:…` or `file:…` |
| `compile-lint-regression` | compile, lint and regression checks passed, with evidence | `check:…` |
| `final-state` | verification happened after the last edit, not only after an earlier revision | `final-state` |
| `failure-and-security` | failure paths and security/policy decisions that were exercised | `policy` |
| `backward-compatibility` | compatibility, and any data migration, or a justified non-applicability | `diff` or `file:…` |
| `privacy-and-secrets` | the secret scan result; a value is never reported | `secrets` |
| `incomplete-work-and-risks` | known gaps and residual risks | `diff` or `final-state` |

The structured reply is strict:

```json
{
  "verdict": "APPROVE" | "REJECT",
  "answers": [
    { "question": "acceptance-criteria", "answer": "…", "evidence": ["spec"], "applicable": true }
  ],
  "feedback": ["actionable feedback for the coder"]
}
```

`REJECT` without actionable feedback is malformed. A malformed reply is a rejection, not an approval.
`APPROVE` is accepted only when the submission is well formed, every question is answered with the
required evidence, and **no deterministic failure exists**.

## Fail-closed rules (runtime, not prompt)

The evaluator computes the deterministic findings **before** it looks at the model's verdict, and a
model's `APPROVE` cannot override any of them:

- **Malformed output.** Truncated, empty, unparseable JSON, a missing `APPROVE`/`REJECT`, a duplicate
  question, an empty answer, an inapplicable answer with no reason, or a rejection with no feedback is a
  `REJECT`. The malformed reply is recorded as such. A `question` field that echoes the prompt's line but
  begins with exactly a known id followed by a separator is normalised to that id (an unknown id still
  rejects); this was added after the first paid G run returned a substantively approving submission that
  named each question as `<id>: <text>`.
- **Absent test evidence.** No check ran, or a check did not pass. A skip is not a pass.
- **Mandatory checks not run.** The checks must have run after the last edit of the final attempt.
- **Unsupported claims.** An evidence reference the runtime did not supply, or a question citing none
  of its required references, is a rejection.
- **Uncertainty.** An answer that says it cannot verify, is unsure, untested, inconclusive, has no
  evidence, assumes a result, or states an outcome as unknown fails closed. A description of an unknown
  **input** (an unknown tag, unknown keys) is not a doubt about the result and no longer rejects; the
  first paid G run exposed that false positive.
- **Access policy.** Any denied policy decision fails the audit. A model cannot approve around the
  authorizer.
- **Secrets.** A secret-like pattern in a changed file fails the audit. Only the path and the pattern
  name are recorded, never the matched value.
- **No work.** No changed file, or no acceptance criteria, fails the audit.

## The loop and the retry budget

1. The coder plans, then returns whole files plus a boolean `done`.
2. Every write and every sandbox command is authorised by the policy engine first.
3. The runtime runs the configured checks in the sandbox, after the last write.
4. The audit runs on **every completion path**: whenever the coder says `done`, and whenever a
   candidate's checks pass even if it did not say `done`.
5. `APPROVE` completes the run. `REJECT` appends the audit to the durable history, returns the
   actionable feedback to the **same coding agent**, and restores the baseline for the next attempt.
6. When the revision bound is exhausted the run is `unresolved`, with the last audit's verdict and
   reason. It is never accepted automatically, and a human approval path is not invented.

The auditor is a different declared model family from the coder. It has no write access and never edits
the workspace. Verification is therefore independent of the coder without adding a second coding agent.
The path reuses the existing sandbox runner, policy authorizer, workspace, prompt builders and run
trace; it adds no parallel infrastructure.

## Durable evidence and audit history

Each run writes `audit-history.jsonl` beside its `transcript.jsonl`: one JSON object per audit with the
attempt, timestamp, verdict, malformed flag, issues, feedback, the submitted answers and the
deterministic evidence the auditor saw. The run record carries a `finalAudit` summary
(`status`, `attempts`, `audits`, `finalVerdict`, `historyFile`, `checks`, `policyDenied`), and
`audit.eventsRecorded` equals `audit.eventsExpected` only when every audit was written. A history write
that fails ends the run `failed`; losing the record is not allowed to look like an approval.

## Benchmark wiring

E resolves as `agents: "single"`, `verification: "test-execution"`, `governanceGate: true`,
`finalAudit: true`, and no ablations. `stagesFor(E)` is `plan, code, test`; there is no reviewer stage,
because the audit is the verification.

A live E run needs the same gates as every live run (`LIVE_MODEL=1`, `--confirm-live`, a stated pass and
route cap). The auditor uses the `REVIEW_MODEL_*` route, and `routesPerRun(E)` is 2, so the pass
preflight reserves capacity for the coder and the auditor. An E run never reaches the network except
through the guarded transport.

## Non-regression tests

- `packages/runtime/src/final-audit.test.ts` proves the ten questions, strict parsing, and that a
  deterministic failure, absent test evidence, a missing answer, an unknown evidence reference, an
  uncertainty phrase, a secret finding or a denied policy decision **rejects even when the model says
  APPROVE**.
- `packages/runtime/src/single-agent-audit.test.ts` proves approval on the first attempt, rejection
  returning to the same agent and completing on a later attempt, `unresolved` on an exhausted budget,
  deterministic failure overriding an approving auditor, policy denial failing the run, and the audit
  running even when the coder did not declare done.
- `benchmark/src/configurations.test.ts` proves E is a single agent with the gate on, no mesh and no
  ablations, and that C's ablations are refused on E.
- `benchmark/src/live-executor.test.ts` proves an end-to-end E run writes `audit-history.jsonl`, sends
  no reviewer prompt, and ends `unresolved` when the audit keeps rejecting.
## Evidence boundary

The earlier E implementation added the capability and its non-regression tests without a paid benchmark.
It does not re-run, modify or optimise configuration C, and it does not touch the completed S2 or H
evidence. Configuration E has **no score on the existing held-out set H** and must not be evaluated on
it: H was consumed for D, and any E number on it would be a seen-set result.

## Future evaluation: a fresh held-out set H2

Evaluating E against any other configuration requires a **separately authored, fresh held-out corpus,
H2**, created after this change:

- **Authored separately.** H2 is written by someone other than the author of E, and not by the agent
  whose configuration is being measured. Its tasks are new; none is reused from H, from the consumed
  test split, or from S2.
- **Pre-registered and frozen.** Before any E run, H2 records what makes a task "hard", its set sizes,
  its dev/test rule (E gets no dev look at H2), its checksum manifest and a freeze marker. The
  discriminating-corpus gate must pass; every hidden suite must fail on the pristine snapshot.
- **Equal total budgets.** Every compared configuration gets the **same total token budget**, the same
  per-route USD cap, the same pass ceiling and the same repeats. E's mandatory audit calls are charged
  to E's own total; it is not given extra headroom for them, and no configuration is given more total
  budget than another. The comparison is paired per task, with the same metric and scoring applied to
  every arm.
- **E is compared, not declared better.** The output is a paired difference with an interval and a
  sign test, under the pre-registered criterion. A run that stops short is `unresolved`, and an
  unresolved run is not counted as a pass.

Until H2 exists, is frozen and a separately authorised pass is run, E has no held-out result. Development runs do not establish a held-out comparison.