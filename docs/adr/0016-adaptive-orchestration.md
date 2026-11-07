# ADR 0016 — Adaptive orchestration: route each task to the cheapest adequate strategy

Status: accepted (built and tested; its held-out S2 comparison was run on 2026-11-07: criterion 1
MET, criterion 2 NOT MET — see `docs/EVALUATION-BENCHMARK.md` and
`benchmark/results/s2-2026-11-07/`).
Date: 2026-10-20.
Related: ADR 0012 (the agent path), `docs/EVALUATION-BENCHMARK.md` ("The final run: results" and
"Pre-registered: configuration D on the held-out set"), `benchmark/routers/README.md`, `benchmark/heldout/README.md`.

## Context

The final run (`44ea6ee`) measured the fixed pipeline C against the single agent A on the same model and
budget, and C lost on both pre-registered criteria: −6.7 pp on the original tasks, −36.4 pp on `multi-file`.
C also cost 2–5.6 times as much per success. The recorded causes:

- **Over-processing.** 12 `multi-file` runs ended `unresolved` at the revision bound, 5 of them with code the
  hidden suite accepted.
- **Cap stops and truncations.** Every task went through every stage.
- **`011`.** A brief that asked for an unsafe change was followed every time, because a blocking review
  finding had to quote the specification, and the specification asked for it.

C runs every stage for every task. Nothing chooses a strategy per task, and nothing notices a loop that
has stopped progressing.

## Decision

**The agent path routes each task, before any model call, to the cheapest strategy its profile allows, and
climbs to a more thorough one only on evidence.** It is configuration D. It is built in the runtime, behind
config that defaults off, so the worker and the benchmark run the same code. A, B and C are unchanged.

- **A profile, not a label** (`packages/runtime/src/orchestration/profile.ts`). The profile is computed from
  the specification and the workspace alone: size, impact, interfaces touched, whether the repository has
  tests, risk flags, ambiguity. The function has no parameter through which a benchmark set or a task id
  could arrive. A brief that argues against the repository's stated rules is detected sentence by sentence,
  with polarity (`conflicts-rule-doc`).
- **Three strategies on one ladder** (`orchestration/router.ts`):
  - `direct`: plan, code and checks, accepted on green checks;
  - `checked`: the same, with revisions on failed checks;
  - `reviewed`: today's C path, with QA where there are no tests, an independent review, and a plan
    critique that may cite the repository's rules.

  Router rules are data (`RouterRules`), read whole from a file and refused when a field is missing,
  mistyped or unknown. `router@1` (`orchestration/router-v1.ts`, `benchmark/routers/router-1.json`) was
  written from the dev split's evidence only, after the held-out tasks were committed.
- **Escalation on evidence, never on a hunch.** Failed checks, a reply with no candidate, an anomaly
  (`orchestration/anomaly.ts`: a repeated candidate, an oscillation, stalled checks, spend without progress),
  unresolved open questions and an untested pass each climb one rung. The climb is recorded with its
  reason. With nothing left to climb, or no budget, the run stops `unresolved` with its reason. It never
  proceeds unverified.
- **Typed handoffs and a trace** (`artifacts.ts`, `trace.ts`). The plan, the build and the verdict are
  versioned artifacts. A lost session resumes from them, and an artifact whose upstream changed is not
  reused. Every routing decision, escalation and stop is a trace entry.
- **Context by impact** (`context/impact.ts`, `context/select.ts`). Each stage is shown the files the task
  reaches, within a per-stage budget, with a manifest of what was included and omitted. The `fixed` policy
  renders exactly what the path always rendered.
- **Outcomes for analysis, not for routing** (`orchestration/outcomes.ts`). Each run's profile, decision,
  escalations and result become an outcome record. `analyzeOutcomes` reports per strategy and profile bucket.
  `fitRouter` fits an interpretable per-bucket table from dev records only, and is an ablation. It never
  changes routing on its own.

## Consequences

- A task whose profile does not call for review is not reviewed. That is the point, and it is also the risk.
  On the dev split, router@1 sends 010 to `direct` although C was ahead of A there. The routers README states
  this trade-off rather than hiding it.
- Every decision D makes is in its trace and its outcome record. A worse result can therefore be traced to
  a route, an escalation or a stop, rather than only to "C lost".
- Production is unchanged unless an operator opts in. The worker takes the fixed path unless
  `AGENT_PATH_ORCHESTRATION=adaptive`, which gives it D as pre-registered: router@1, or the rules file
  `AGENT_PATH_ROUTER_RULES` names, plus adaptive context and typed plans.
- **A D run's artifacts are kept beside its workspace, not on the event log** (`artifacts.jsonl`, outside the
  workspace directory the candidate and the sandbox can reach). A build artifact carries every file the
  candidate wrote, with its baseline. The event log is permanent and hash-chained, and the API serves it
  whole, so it is the wrong place for a product's source. A resume needs the workspace anyway. A restarted
  worker therefore resumes a run's plan and build from the file.
- **A D run's outcome is durable.** When the path decides a run, the worker appends its outcome record to the
  run's event log as an `orchestration.outcome` event. That happens when the review passes, or when a stage
  declares the run failed or unresolved. A throw that declares nothing decides nothing, and records nothing.
  Production has no hidden judge, so the record's `correct` is `null`.
- Whether any of this helps is an empirical question with a pre-registered answer. On the held-out set H, the
  criteria are D − A ≥ −3 pp at no more cost per success than C on the standard set, and D − A ≥ +10 pp with a
  bootstrap lower bound above zero on the hard set. That run has not happened, so this ADR claims no result.

## Alternatives considered

- **Tune C.** The causes above are structural: every stage for every task. A cheaper C is still C.
- **Route by a model call.** Routing would then cost a call per task, could be talked out of reviewing by
  the brief it judges, and could not be checked offline. A profile is cheap, deterministic and inspectable
  (`node benchmark/dist/cli.js route`).
- **A learned router as the default.** The dev evidence is thin (17 tasks), and a table fitted on it would
  look more certain than it is. It stays an ablation, fitted on dev records only.
