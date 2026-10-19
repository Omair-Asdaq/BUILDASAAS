# ADR 0015 — A build adopts an approved research scope, by digest

Status: accepted.
Date: 2026-10-19.
Related: ADR 0010 (the request travels in the job payload), ADR 0012 (the agent path),
`docs/POLICY-AND-GOVERNANCE.md` (`research.scope`), `apps/worker/src/adopted-scope.ts`.

## Context

The research path's `specify` stage drafts a build brief from the top ranked problem and raises it as the
`research.scope` approval. The approval ended the trail. The brief lived only in the stage's detail, and the
agent path builds only from a `spec` param typed into a new run. So what was built was whatever was pasted,
not what an operator approved, and nothing tied the two together. The plan's `product` run kind (idea to
tested code) needed a link between the phases.

## Decision

**The approved brief is recorded, and a build reads it back only through the approval that names it.**

- After an `approved` decision, `specify` appends `research.scope_adopted` (`{runId, title, brief,
  operation, digest}`) to the event log. It writes no new table, and the record sits inside the hash chain.
- The approval's operation carries the brief's digest: `adopt "<title>" (brief sha256:<16 hex>) as the
  specification of a build, from research run <id>`. What the operator approves names this exact text.
- An agent-path stage with `adoptedScope: true` (and no `spec`) resolves the brief of `scopeRun`, or of its
  own run when that is absent. Resolution is `EventLogScopes.resolve`, and it requires all of the following:
  - the recorded brief hashes to its recorded digest;
  - the operation carries that digest;
  - an `approved` `research.scope` decision on the same run names that operation.

  Anything less is a `failed` stage, and no workspace is created.
- A stage that carries both `spec` and `adoptedScope` is refused rather than silently choosing one.
- A `product` run is `scope → collect → normalize → score → specify → plan → code → test → review` in one
  run. The build stages run only after `specify` succeeds, and `specify` succeeds only on an approval. A
  denied or timed-out scope therefore ends the run before anything is written.
- The console offers **Build from this scope** on any other run that adopted one. This starts a separate
  `build` run whose stages name `scopeRun`.

## Consequences

- An approval of one brief can never authorise building another: not a redraft (a new digest, hence a new
  approval), and not an edited event (the digest check fails).
- The brief still derives from web content. Approval makes it the operator's **specification**, not trusted
  input: the agent path keeps treating model output and workspace writes as untrusted, and a live-system
  action still needs its own approval.
- The approval wait holds a worker slot for up to `APPROVAL_TIMEOUT_MS`, as every durable approval does
  today. A run that ends at the approval and resumes as a continuation is not built.
- Not done: deploying the built product. That needs an image built from the run's workspace, which the
  deployment provider can address by digest. Until then a `product` run ends at a reviewed, tested build.
