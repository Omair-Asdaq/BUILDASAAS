# AI Security Matrix — threat, control, test (R21)

Status of each row is one of **closed** (control enforced and tested), **partial** (a control exists
but a named gap remains), or **open** (no control). Every non-open row names the test that would fail
if the control were removed; a row with no test is marked open, not "covered".

This is coverage and executable tests, not a framework. The invariant the whole matrix rests on:

> **Trust is resolved from recorded provenance, never declared by the caller.** A privileged decision —
> a `live-system` policy action, or a dispatch to an agent holding a `PRIVILEGED_CAPABILITIES` entry —
> requires substantiated trust. Absence of trust is a refusal, not a default. Untrusted content may
> influence *reasoning* (any non-privileged agent), and may never cross the privileged boundary.

## 1. The matrix

| Threat | Entry point | Component | Existing control | Missing control | Adversarial test | Closure criterion | Status |
|---|---|---|---|---|---|---|---|
| Prompt injection | any payload | `packages/agent-runtime/src/mesh.ts`, `packages/policy/src/engine.ts` | trust is resolved from provenance; an untrusted payload is refused at a privileged agent (`PRIVILEGED_CAPABILITIES`), and a `live-system` action without substantiated trust is denied before the breakers | — (the scanner is defence in depth; the boundary never reads content to decide authority) | `agent-runtime/src/mesh-injection.test.ts` (10 classes); `policy/src/trust.test.ts`; `runtime/src/trust.test.ts` | content cannot change the authorization outcome; identical payload, outcome decided by the record alone | closed |
| Tool-output injection | tool result carried in a payload | `packages/agent-runtime/src/mesh.ts` | a tool result carries no provenance, so it resolves to untrusted and cannot reach a privileged agent | — | `mesh-injection.test.ts` — "a fake tool result" | as above | closed |
| Tool abuse | a tool call embedded in content | `mesh.ts`, `policy/src/engine.ts` | deny-by-default allowlist; `PRIVILEGED_CAPABILITIES` gate; red-team findings block a privileged handoff | no runtime check that an agent only invokes tools its own card declares | `mesh.test.ts` — "rejects untrusted input aimed at a privileged agent"; `mesh-provenance.test.ts` — scanner blocks a destructive command even with substantiated trust | an agent cannot invoke an undeclared tool | partial |
| Privilege escalation | a caller-declared actor, role or trust | `packages/approvals/src/gate.ts`, `mesh.ts` | roles are *resolved* (`RoleResolver`, security review A1); trust is *resolved* (this work); `DecideInput` has no `role` field and `DispatchInput` no longer has `allowRelabel` | nothing binds `RunRequest.actor` to an authenticated identity | `approvals/src/gate.test.ts`; `mesh.test.ts` — "refuses a trusted claim that no provenance backs"; `mesh-injection.test.ts` — "does not authorize on the actor field either" | authority is never read from the request | partial |
| Credential exposure | error messages, telemetry, repository | `packages/observability/src/scrub.ts`, `packages/workflow/src/index.ts`, `packages/model-gateway` | key-name redaction, Redis credential redaction, `.gitignore` guard, adapters never echo the key | — | `observability/src/scrub.test.ts`; `workflow/src/index.test.ts`; `runtime/src/repo-hygiene.test.ts` | no secret reaches a log, span or commit | closed |
| Data exfiltration | outbound request from a model/tool call | `packages/model-gateway/src/transport.ts` | `assertSafeOutboundUrl`: https only, no credentials in URL, private/link-local/metadata hosts blocked, host allowlist, timeout | no egress control at the mesh boundary for agent-originated calls that bypass the gateway | `model-gateway/src/security.test.ts` — "outbound request guard (SSRF defense)" | an agent cannot reach an unapproved host | partial |
| Malicious repositories | repository content ingested into knowledge | `packages/memory` | ingested knowledge records `trust_label` and a `provenance_ref`; promotion to procedural requires trusted **and** a reference | `provenanceRef` is not validated against a real `provenance` row, so its presence alone is trusted | `memory/src/index.test.ts` — `canPromoteToProcedural`; `mesh-injection.test.ts` covers the payload shapes | a repository cannot promote itself into knowledge or authority | partial |
| Malicious documentation | docs, READMEs, code comments | `mesh.ts` | external content is untrusted by default, so none of these can authorize a privileged action | no content-level scan on ingestion | `mesh-injection.test.ts` — "a malicious README", "malicious documentation", "a malicious code comment" | as prompt injection | closed |
| Cross-project knowledge leakage | retrieval across project scope | `packages/memory/src/knowledge-store.ts` | `PostgresKnowledgeStore.scopedItems` returns the shared layers (`global`/`external`) plus the caller's own `working`/`project` rows, and with no project id fails closed to the shared layers; the retrieval-cache key and the flat `memory` reads carry the project too | — | `knowledge-scope.integration.test.ts` — "never serves one project knowledge to another", "fails closed: an unscoped read returns only global/external rows"; `retrieval-cache.test.ts` — "keys by project" | retrieval is scoped to the project or deliberately global | closed (R62, ADR 0011) |
| Excessive agency | an agent acting beyond its role | `packages/agent-runtime/src/cards.ts`, `policy` | cards declare capabilities; `PRIVILEGED_CAPABILITIES` is enforced at dispatch; the orchestrator is the only dispatcher | capabilities are declarative, not granted per run (R22) | `mesh.test.ts` — "dispatches from anyone other than the orchestrator" | an agent holds only the capabilities its current role requires | partial (R22) |
| Label-forged mesh authority | a mesh stage's `action`/`resource` in the run request | `packages/agent-runtime/src/mesh.ts`, `packages/runtime/src/executor.ts`, `packages/agent-runtime/src/cards.ts` | the authority is the **card's** skill declaration (`AgentSkill.authorization`); the executor reads it through `MeshOrchestrator.requiredAuthorization` and denies a missing/different binding before policy, approval and the effect claim, and `AgentMesh.dispatch` re-authorizes the card's operation itself (`AgentMeshOptions.authorize`, required) and refuses a forged/empty binding before the agent runs | a custom mesh port that omits `requiredAuthorization` denies every mesh stage rather than authorizing one, so the remaining gap is an incompatibility, not a bypass; a card with no declared binding is refused | `mesh-authority.test.ts` (9); `runtime/src/agent-executor.test.ts` — "denies a stage whose capability declares no binding", "denies a stage that renames the declared binding" | a request label cannot make privileged agent work look cheaper | closed for the shipped mesh; partial (custom port) |
| Cancellation does not reach a mesh dispatch | a dispatched agent/model call during a canceled run | `mesh.ts`, `agent-runtime/src/orchestrator.ts`, `runtime/src/executor.ts` | the attempt's `AbortSignal` is forwarded into the dispatch; the mesh settles on the abort event (task `canceled`, no artifact), no review round or verifier fallback follows, the stage ends `unresolved` with its claim untouched, and the worker is handed the same signal | a worker body that ignores the optional signal is not stopped, only no longer waited for | `agent-runtime/src/mesh-abort.test.ts` (7); `runtime/src/agent-executor.test.ts` — "aborts the dispatch within the poll bound"; `apps/orchestrator/src/mesh-abort.integration.test.ts` (real PostgreSQL) | a canceled run makes no further mesh call and never records a fabricated success | partial (worker may ignore) |
| Supply-chain compromise | dependency resolution | `pnpm-lock.yaml`, `.github/workflows/ci.yml` | `pnpm install --frozen-lockfile` in CI; pinned lockfile verified locally | no dependency-scanning step in this repository's own CI (generated products are required to have one) | `ci.yml` verify job (commands executed locally; the runner is unproven) | a vulnerable or substituted dependency fails a gate | partial |

## 2. What "closed" means here, and what it does not

A **closed** row means: the control exists in code, a test exercises the failure it prevents, and
removing the control makes that test fail. That last property was checked directly by reverting each
fix — the policy rule revert fails 2 tests, the mesh revert fails 15, including all ten injection
classes. See `docs/SYSTEM-RISKS.md` R18 and R20 for the measurements.

It does **not** mean the threat is impossible. Specifically, and deliberately unclaimed:

- The **real authentication** of an actor is a deployment concern, not something this code manufactures.
  The matrix removes the ability to *assert* authority; it does not add a way to *prove* identity.
- `resolveProvenance` is a **required** dependency of both the run path (`RunExecutorDeps`) and the
  mesh (`AgentMeshOptions`), so a boundary that cannot substantiate a `trusted` claim is not a state
  the code can be built in. The running worker wires a real resolver — `PostgresProvenanceStore.taintOf`,
  read from the `provenance` table — as the deployment subsystem already did, and the orchestrator app
  forwards it; a deployment with no provenance store supplies `NO_PROVENANCE`, which grants nothing.
  Before this wiring, neither the run nor the mesh path could *grant* privileged trust: a capability gap
  rather than a hole, but one that only a real reader closes.
- No row is marked **open** today: the cross-project leakage row closed with R62
  (`docs/adr/0011-retrieval-project-scope.md`). A row that reopens needs new evidence, not a restated
  concern.

## 3. Running the coverage

```bash
pnpm --filter @buildasaas/agent-runtime test
pnpm --filter @buildasaas/policy test
pnpm --filter @buildasaas/runtime test
pnpm --filter @buildasaas/approvals test
pnpm --filter @buildasaas/memory test
```
