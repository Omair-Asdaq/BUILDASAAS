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
| Tool abuse | a tool call embedded in content | `mesh.ts`, `policy/src/engine.ts` | deny-by-default allowlist; `PRIVILEGED_CAPABILITIES` gate; red-team findings block a privileged handoff; **`dispatch` refuses any skill the target's card does not declare, before the handler and before the trust checks (2026-12-05)** | — closed | `mesh-skill-scope.test.ts` — "refuses a skill the target never declared, and never calls its handler"; `mesh-injection.test.ts` — "rejects untrusted input aimed at a privileged agent"; `mesh-provenance.test.ts` — scanner blocks a destructive command even with substantiated trust | an agent cannot invoke an undeclared tool | closed |
| Privilege escalation | a caller-declared actor, role or trust | `packages/approvals/src/gate.ts`, `mesh.ts` | roles are *resolved* (`RoleResolver`, security review A1); trust is *resolved* (this work); `DecideInput` has no `role` field and `DispatchInput` no longer has `allowRelabel` | nothing binds `RunRequest.actor` to an authenticated identity | `approvals/src/gate.test.ts`; `mesh.test.ts` — "refuses a trusted claim that no provenance backs"; `mesh-injection.test.ts` — "does not authorize on the actor field either" | authority is never read from the request | partial |
| Credential exposure | error messages, telemetry, repository | `packages/observability/src/scrub.ts`, `packages/workflow/src/index.ts`, `packages/model-gateway` | key-name redaction, Redis credential redaction, `.gitignore` guard, adapters never echo the key | — | `observability/src/scrub.test.ts`; `workflow/src/index.test.ts`; `runtime/src/repo-hygiene.test.ts` | no secret reaches a log, span or commit | closed |
| Data exfiltration | outbound request from a model/tool call | `packages/model-gateway/src/transport.ts`, `packages/research/src/web.ts` | `assertSafeOutboundUrl`: https only, no credentials in URL, private/link-local/metadata hosts blocked, host allowlist, timeout — enforced on the gateway transport **and** on every production source fetch, at **every** redirect hop, plus a DNS-rebinding check (`HttpSourceFetcher.assertPublicResolution`); the worker wires `new PoliteFetcher(new HttpSourceFetcher())` (`apps/worker/src/main.ts:604`) and authorizes each host as `web_fetch` first | — closed for the fetchers this repository ships; a *new* fetcher injected through `ResearchPorts.fetcher` is the consumer's to guard | `model-gateway/src/security.test.ts` — "outbound request guard (SSRF defense)"; `model-gateway/src/egress-lookup.test.ts` — the rebinding case; `research/src/engineering.test.ts` — `GuardedSourceFetcher` refuses before the delegate | an agent cannot reach an unapproved host | closed |
| Malicious repositories | repository content ingested into knowledge | `packages/memory` | ingested knowledge records `trust_label` and a `provenance_ref`; promotion to procedural requires trusted **and** a reference; **the reference's own `taint` is resolved and must be `trusted`, so the caller's label is not the authorisation (2026-12-05)** | — closed | `memory/src/index.test.ts` — `canPromoteToProcedural`; `memory/src/postgres.integration.test.ts` — "refuses procedural memory backed by a provenance recorded untrusted", "…names no recorded row", and the positive case; `mesh-injection.test.ts` covers the payload shapes | a repository cannot promote itself into knowledge or authority | closed |
| Malicious documentation | docs, READMEs, code comments | `mesh.ts` | external content is untrusted by default, so none of these can authorize a privileged action | no content-level scan on ingestion | `mesh-injection.test.ts` — "a malicious README", "malicious documentation", "a malicious code comment" | as prompt injection | closed |
| Cross-project knowledge leakage | retrieval across project scope | `packages/memory/src/knowledge-store.ts` | `PostgresKnowledgeStore.scopedItems` returns the shared layers (`global`/`external`) plus the caller's own `working`/`project` rows, and with no project id fails closed to the shared layers; the retrieval-cache key and the flat `memory` reads carry the project too | — | `knowledge-scope.integration.test.ts` — "never serves one project knowledge to another", "fails closed: an unscoped read returns only global/external rows"; `retrieval-cache.test.ts` — "keys by project" | retrieval is scoped to the project or deliberately global | closed (R62, ADR 0011) |
| Excessive agency | an agent acting beyond its role | `packages/agent-runtime/src/cards.ts`, `mesh.ts`, `policy` | cards declare capabilities; `PRIVILEGED_CAPABILITIES` is enforced at dispatch; the orchestrator is the only dispatcher; **`register` refuses a card that may take untrusted input and holds a privileged capability, so the Rule-of-Two violation is unrepresentable rather than a per-call check (2026-12-05)** | capabilities are declarative, not granted per run (R22) — the roster still has node-tool mismatches (`devops` holds `sandbox_exec`), which R22's own closure asks to audit | `mesh.test.ts` — "dispatches from anyone other than the orchestrator"; `mesh-skill-scope.test.ts` — "refuses to register a card that takes untrusted input and holds a privileged capability", "names every privileged capability it refuses" | an agent holds only the capabilities its current role requires | partial (R22) |
| Supply-chain compromise | dependency resolution | `pnpm-lock.yaml`, `.github/workflows/ci.yml`, `.github/dependabot.yml` | `pnpm install --frozen-lockfile` in CI; pinned lockfile verified locally; **`pnpm audit --prod` is a gate in the `verify` job and must report "no known vulnerabilities" (2026-12-05)**; Dependabot proposes the security and routine bumps weekly | a *devDependency* advisory is not gated by `--prod` (a deliberate, separate decision); nothing verifies a dependency's provenance beyond the registry | `pnpm audit --prod` exit 0 locally; `ci.yml` `verify` job runs it after `pnpm install` | a vulnerable or substituted dependency fails a gate | partial (prod-only) |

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
