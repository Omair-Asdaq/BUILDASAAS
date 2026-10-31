# ADR 0012 — The real agent path runs as stage handlers, with a bounded revision loop

Status: accepted.
Date: 2026-10-09.
Related: `docs/AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/SYSTEM-RISKS.md` R35, ADR 0010 (a run's request
travels in the job payload), `docs/VERIFYING.md`.

## Context

The mesh, the roster, the reviewer and the verifier all existed, but nothing generated code: the
default roster executor was `echoWorker`, which echoes its input, and the only model-calling worker
(`buildRoleWorker`) was used by tests alone. So "plan → code → test → review" was a shape without a
path. Four things had to be decided at once, and each had a wrong answer available:

- where the loop lives, given the executor invokes each stage exactly once;
- who authorises a model's output before it becomes a file on disk;
- what a *skipped* check means to a gate;
- how a reviewer can be known to be independent.

## Decision

**The path is four `StageHandler`s on the existing seam, and the `code` stage owns the loop.** The
executor is unchanged: a stage runs once, so a loop *across* stages has nowhere to live. `plan`, `test`
and `review` are ordinary one-shot stages; `code` drives plan-informed implementation, verification and
up to `maxRevisions` revisions inside one invocation.

- **Every effect is authorised before it happens.** A model completion, a workspace write and a
  sandbox command are all untrusted input, so each is passed to `PolicyEngine.authorize` first, and a
  denial throws — it stops the stage rather than being recorded beside it. The sandbox's egress
  allowlist is the network control, and it is supplied only from configuration.
- **A skip is not a pass.** The tester requires every configured check *and* every acceptance case to
  have `passed`. A `skipped` case makes the evidence not-passed and names itself in the detail
  (`a skip is not a pass`, methodology M18).
- **A reviewer is declared independent, never assumed.** The coder and the reviewer carry a declared
  `family`; an equal family is reported "not independent" and is never a pass. The family is
  configuration, never inferred from the provider, the base URL or the model name — a label is not
  lineage.
- **The bound is configuration, validated at boot.** `loadAgentPathConfig` reads
  `AGENT_PATH_MAX_REVISIONS` and refuses anything below 1, so a run cannot discover its own bound is
  nonsense while spending it.
- **Exhaustion is `unresolved`, not `failed`, and it hands off.** A run that did not converge has not
  been shown to be wrong — only to be undecided — so the last candidate is raised through the approval
  gate. The original implementation allowed human acceptance to complete the stage even with failing
  checks; the final audit changed this: an operator can acknowledge the handoff, but the run remains
  `unresolved` until required verification and review actually pass.
- **Rejected revisions become negative knowledge.** Each rejected attempt is recorded through the
  governor as a `failure` observation with an `FailureRecord`, so a failed approach is never retried
  blindly (Rule 8).
- **A rejected revision is reverted.** The workspace is snapshotted once before the first write, and
  every later attempt restores to it first, so attempt *n+1* starts from the specification's state
  rather than from attempt *n*'s leftovers.

The request template asks for retry-safe handling on `plan`, `test` and `review`, but an untrusted
request cannot establish that property: the registered handler must independently attest to safety.
The built-in path currently retains ambiguous claims instead of automatically releasing them.

## Consequences

- The path is testable without a container or a provider: the model, the workspace, the runner and the
  acceptance leg are four injected ports, and the unit suite drives them with a deterministic fake
  model. Seventeen unit tests cover the loop, the skip rule, the family check, the policy refusals and
  the handoff.
- Because the loop lives in one stage, a `build` run that also schedules the `test` and `review` stages
  re-verifies the final candidate. That is deliberate and cheap — the later stages are the same checks
  applied to the settled artifact — but it is a consequence of leaving the executor alone, and it is
  recorded here rather than discovered later.
- The revision bound and the queue's own attempt limit are different numbers governing different
  things: the bound is how many *candidates* one delivery may produce, the attempt limit is how many
  times a lost delivery may be redelivered.

## Alternatives rejected

- **Change the executor to loop over a stage.** The plan for this phase says the executor is unchanged,
  and the loop is a policy about *how much work to attempt*, which belongs to the workflow that owns
  the bound, not to the spine that runs one stage.
- **Let the queue's attempt count be the revision bound.** It is a bound, but a hidden one: the handler
  cannot see which attempt it is on, so it cannot distinguish "revision" from "redelivery of work that
  may already have been applied" — and those need opposite handling.
- **Infer the reviewer's independence from the provider or the model name.** Two instances of one model
  behind different names would pass as an independent pair, which is the failure the check exists to
  prevent.
- **Treat an exhausted loop as `failed`.** Nothing established a failure, and the whole point of the
  declared outcome is that `unresolved` and `failed` are different claims.

## Wiring (added 2026-10-09)

`apps/worker/src/agent-path.ts` registers the four stages in the worker's handler registry — the same
registry `WORKER_HANDLERS` populates — so the path is reachable from a running worker. It composes a
path **per run** (`context.runId`), because `buildAgentPath` is deliberately bound to one run; the
four stages of a run share one session, and each run gets its own workspace under
`<AGENT_PATH_ROOT>/runs/<runId>/`. The registry is inert unless `AGENT_PATH_ROOT` is set, so an
unconfigured worker behaves exactly as before.

Two gated legs have been **run**: `apps/worker/src/agent-path.integration.test.ts` (the path through
the worker against live Postgres and Redis, with a fake model/sandbox/acceptance) and
`packages/runtime/src/agent-path-sandbox.integration.test.ts` (the tester inside the real Docker
sandbox, gated on `SANDBOX_DOCKER=1`).

## Not done in this phase (stated, not implied)

The `LIVE_MODEL` smoke test is **not** run: a live provider call needs confirmation, and the second
provider's first call especially so. The worker also wires no human decision channel, so an exhausted
revision loop declares `unresolved` without blocking; the approval handoff is a tested capability with
an injected gate (see the phase-3 unit suite).
