# Configuration G: adaptive orchestration with a mandatory final audit

Configuration G is configuration D (`docs/EVALUATION-BENCHMARK.md`) **plus one runtime gate**. D already
routes, plans, codes, tests and reviews. G changes none of that. After every D stage has run, the runtime
builds deterministic evidence from what actually happened, and a separate declared model family must
return a strict structured `APPROVE` for the ten mandatory questions. A model's approval is necessary and
never sufficient: a failed check, absent test evidence, a denied policy decision, a finding the evidence
refutes, an unsupported citation or an expression of uncertainty rejects regardless of the verdict.

G is a separate configuration. D is not modified, and C, E and F are not modified. The only difference
between D and G is the audit gate, so `G − D` measures the gate.

## Where it lives

| Path | What it is |
|---|---|
| `packages/runtime/src/final-audit.ts` | the shared audit contract: the ten questions, strict parsing, evidence construction, secret redaction, deterministic evaluation and the fail-closed rules |
| `packages/runtime/src/mesh-audit.ts` | G's orchestration: runs D's plan/code/test/review, records real evidence, runs the audit on every completed path, retries a rejected attempt, and never accepts an exhausted budget |
| `packages/runtime/src/agent-path.ts` | D's path; `AgentPathConfig.auditFeedback` carries a rejection into the next attempt's first code prompt |
| `benchmark/src/configurations.ts` | G resolves as D's switches with `finalAudit: true` and no ablations |
| `benchmark/src/live-executor.ts` | wires G to the guarded gateway, the policy authorizer, the sandbox runner, the trace and a durable audit history |
| `packages/runtime/src/mesh-audit.test.ts`, `final-audit.test.ts`, `benchmark/src/live-executor.test.ts`, `configurations.test.ts` | the conformance and non-regression suites |

## What the audit sees, and where it comes from

The auditor is shown evidence the runtime observed, not the coder's claims about it:

| Evidence | Source |
|---|---|
| acceptance criteria | the task specification, bounded |
| changed files and diff | the pristine run snapshot versus the final workspace, after every D stage |
| test evidence | every real sandbox command the run executed, with its exit code, timeout flag and output |
| final state | whether at least one command began after the last workspace write |
| policy | every authorizer decision, including denials and the audit call's own authorization |
| secrets | a scan of the changed files; the finding names the path and the pattern, never the value |
| evidence references | `spec`, `diff`, `final-state`, `policy`, `secrets`, `file:<path>`, `check:<name>` |

A secret-like match is redacted from the diff, the commands, the outputs and the criteria before the
evidence is shown to the auditor or appended to the durable history. The auditor learns that a key is
present and in which file; it never receives the key. The same redaction protects the run record's
`nullReason` and trace.

## Fail-closed rules (runtime, not prompt)

- **The D path must complete.** If any D stage throws, there is no completion to audit. The run keeps D's
  own outcome (`unresolved` or `failed`) and is never turned into a success.
- **Malformed output.** Truncated, empty, unparseable JSON, a missing verdict, a duplicate question, an
  empty answer, an inapplicable answer with no reason, or a rejection with no feedback is a `REJECT`.
  A `question` field that echoes the prompt's line but begins with exactly a known question id followed
  by a separator (`"test-evidence: What ran?"`) is normalised to that id, because a real model did this
  on the first paid G run; an unknown id is still rejected, and a duplicate after normalisation is
  still a duplicate. The prompt now also states that `question` must be the id alone.
- **Absent test evidence.** No command ran, or a command did not exit zero, rejects. A skip is not a pass.
- **Checks after the last edit.** At least one command must have started after the final workspace write.
- **Unsupported citations.** A reference the runtime did not supply, or a question citing none of its
  required references, rejects.
- **Uncertainty.** "cannot verify", "untested", "inconclusive", "no evidence", an assumption, and an
  outcome stated as "unknown" or "unknown whether" reject. A description of an unknown **input** — "an
  unknown tag returns early", "unknown keys are a no-op" — does not: the first paid G run was rejected
  twice for that wording, and the rule was narrowed to explicit uncertainty rather than the bare word.
- **Access policy.** A denied decision rejects. The audit call itself is authorized as
  `read model:final-auditor` before the auditor is asked, and a denial fails the run without a call.
- **Secrets.** A secret-like pattern in a changed file rejects, and the value is redacted.
- **No work.** No changed file, or no acceptance criteria, rejects.
- **Lost history.** If the durable audit record cannot be written, the run is `failed`; a lost record is
  not an approval.

## The loop, retries and the budget

1. D runs exactly as it does in configuration D: plan, route, code with its bounded revision loop, test,
   review (or the adaptive route's short-circuit when its strategy accepts on checks).
2. The runtime builds the evidence and authorizes the audit.
3. The auditor answers the ten questions. `APPROVE` with no deterministic failure completes the run.
4. A `REJECT` is appended to `audit-history.jsonl`. If an attempt remains, the workspace is restored to
   the state the run started from and the whole D path is run again, with the auditor's feedback in the
   first code prompt. This is a real retry of the same system, not a second judgement of a cached result.
5. An exhausted audit budget is `unresolved`, with the last verdict and feedback. It is never accepted.

`LIVE_FINAL_AUDIT_ATTEMPTS` bounds the complete D-plus-audit attempts (default 2). The per-run token
budget and the per-route USD cap are the same objects D uses; the auditor is called through the
reviewer's route and its spend lands in the same ledger. G therefore has the **same two capped routes
as D** (`routesPerRun` is 2 for both), and the audit consumes G's own budget rather than being given
extra headroom. The pass preflight's worst-case formula is unchanged between the two arms.

The auditor is a declared family distinct from the coder; the runtime refuses a same-family auditor
before the first call. G reuses the reviewer route by default, so the audit is independent of the
**producer** and shares the reviewer's family. That is stated rather than implied: a deployment that
requires the audit to be independent of the review as well can point `REVIEW_MODEL_*` at a third family;
the run record names the families that acted.

## Durable evidence

Each run writes `audit-history.jsonl` beside its `transcript.jsonl`: one JSON object per audit with the
attempt, timestamp, verdict, malformed flag, issues, feedback, the submitted answers and the deterministic
evidence the auditor saw. The run record carries a `finalAudit` summary (`status`, `attempts`, `audits`,
`finalVerdict`, `historyFile`, `checks`, `policyDenied`) and
`audit.eventsRecorded === audit.eventsExpected` only when every audit was written.

The D path's own report is retained on the run's record (`path`: router version, strategy, escalations,
route reasons, profile), so a G run can be read exactly as a D run plus the gate.

## Benchmark wiring

G resolves as D's switches — `agents: "mesh"`, `verification: "full"`, memory and lessons on, the QA
specialist, an independent reviewer, the governance gate, adaptive orchestration and context, a typed
plan, escalation, `router: "rules"` — with `finalAudit: true` and no ablations. `stagesFor(G)` is
`plan, code, test, review`; the audit is not a fifth stage in the record because it gates the
configuration's completion rather than replacing a D step.

A live G run needs the same gates as every live run (`LIVE_MODEL=1`, `--confirm-live`, a stated pass and
route cap, and router rules through `LIVE_ROUTER_RULES`). The auditor uses the `REVIEW_MODEL_*` route and
`routesPerRun(G)` is 2, the same as D.

## Non-regression tests

- `packages/runtime/src/mesh-audit.test.ts` (14 tests) proves: every D stage runs and only an approval
  completes; the auditor receives the real evidence; a rejection returns for another D attempt with the
  feedback and the workspace restored; an exhausted budget is `unresolved`; a secret, an unsupported
  citation or a malformed reply rejects even beside `APPROVE`; a denied audit never calls the auditor; a
  D path that did not complete is never audited; a lost history write fails the run; a same-family auditor
  and a non-positive attempt bound are refused.
- `packages/runtime/src/final-audit.test.ts` proves the ten questions, strict parsing, the deterministic
  overrides and that a secret value is redacted from all evidence while the path and pattern remain.
- `benchmark/src/configurations.test.ts` proves G is D plus the audit, carries no ablations and keeps its
  governance gate against real adversarial services.
- `benchmark/src/live-executor.test.ts` proves an end-to-end G run writes `audit-history.jsonl`, sends the
  auditor prompt after the reviewer prompt, ends `unresolved` when the audit keeps rejecting, charges the
  audit to the same ledger (G spends more than D for the same task), and refuses a same-family auditor.

## Evidence boundary

Configuration G has **no score on the existing held-out set H** and must not be evaluated on it: H was
consumed for D, and any G number on it would be a seen-set result. Paid development runs of D and G are
evidence that the gate works and that its spend is accounted; they are not a held-out comparison. A
comparison requires a separately authored, pre-registered and frozen corpus and equal total budgets for
every configuration, exactly as `docs/CONFIG-E-FINAL-AUDIT.md` states for E.
