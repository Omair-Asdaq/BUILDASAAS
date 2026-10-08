# Security Review — removing the mistakes AI-generated code ships

Status: fixes applied and tested. Scope: the whole monorepo, plus the generators that emit
**generated products** (so their output is secure by default).

Each class below is a recurring failure mode of machine-written code. Every fix has a proving test
(see the "Proof" column and the package test suites).

## 1. Findings and fixes

### A. Authorization trust-boundary bugs
| # | Bug | Fix | Proof |
|---|---|---|---|
| A1 | `packages/approvals/src/gate.ts` authorized on a caller-supplied `role`, so any caller could claim `release-manager` | Authorization now uses **resolved** roles from an injected `RoleResolver` (`actor → roles`); a role-restricted gate refuses to decide without a resolver. `DecideInput` no longer has a `role` field at all | `approvals/src/gate.test.ts` — "authorizes on resolved roles, never on a self-declared one", "refuses a role-restricted gate when no resolver is configured" |
| A2 | `packages/agent-runtime/src/mesh.ts` trusted a caller-declared `trustLabel`, so untrusted content could be laundered into a privileged agent. The first fix replaced it with a caller-declared `lineageTrust` plus an `allowRelabel` override — which the *same* caller could always supply, because every permitted dispatch is from the orchestrator. The hole was narrowed, not closed | Trust is **resolved, never declared**: a `trusted` claim is honoured only against a provenance the deployment recorded as trusted (`AgentMeshOptions.resolveProvenance`), `lineageTrust` and `allowRelabel` are **gone from the type**, and an unlabelled dispatch is `untrusted`. A claim that cannot be substantiated is refused with the task recorded `rejected`, so `DispatchInput` cannot express the bypass even accidentally | `agent-runtime/src/mesh-injection.test.ts` — ten injection classes cannot cross the privileged boundary; `agent-runtime/src/mesh.test.ts` — "refuses a trusted claim that no provenance backs" |
| A3 | Untrusted content could drive a `live-system` action, because authorization keyed on the `action` string alone — the input's provenance was never an input to the decision (R18–R20). The first fix added the provenance input but refused only an *explicit* `untrusted` label, so an absent label remained a grant | `PolicyContext` carries `trustLabel`/`provenanceId` and the engine **refuses** a live-system action unless the trust is *substantiated* — absence included — before the breakers, so a `humanOnly` breaker cannot downgrade the refusal into an approval. The executor no longer copies the stage's claim: it resolves it through `RunExecutorDeps.resolveProvenance`. `PolicyEngine.classify` derives blast radius from one definition; `Artifact` carries a `Provenance` record; a privileged mesh handoff is rejected when `redTeam` raises a high-severity finding rather than merely reporting it | `policy/src/trust.test.ts` — "refuses it even though the action is allowed", "refuses a live-system action that carries no trust label at all", "refuses rather than downgrading when a human-only breaker is open"; `runtime/src/trust.test.ts` — "refuses a live-system stage that declares no trust at all"; `agent-runtime/src/mesh-provenance.test.ts` — scanner blocks a destructive command even with substantiated trust |

### B. Path / filesystem hazards
| # | Bug | Fix | Proof |
|---|---|---|---|
| B1 | `packages/sandbox/src/workspace.ts` called `rmSync(path, {recursive})` on an unvalidated path — `/`, `C:\`, `..` would be wiped | New `assertInsideRoot` requires an absolute path strictly inside a configured `root`, rejects filesystem roots, traversal, sensitive locations and symlinks; snapshot/restore now require a `WorkspaceGuard` | `sandbox/src/workspace.test.ts` — the whole "path guard" suite |
| B2 | `packages/sandbox/src/docker-args.ts` bind-mounted `request.workspace` with no checks | Workspace is validated against `DockerRunnerConfig.workspaceRoot`; `image` and `command` are required | `sandbox/src/index.test.ts` — "requires a workspace root and rejects unsafe workspace paths", "requires an image and a command"; `docker.integration.test.ts` — "refuses to mount a workspace outside the workspace root" |

### C. Prototype pollution
| # | Bug | Fix | Proof |
|---|---|---|---|
| C1 | `memory/src/chain.ts` assigned untrusted payload keys onto a plain object | Keys are filtered (`__proto__`, `constructor`, `prototype`) and the object is built with `Object.create(null)` | `memory/src/index.test.ts` — "drops dangerous keys from event payloads (no prototype pollution)" |
| C2 | `observability/src/scrub.ts` did the same with attacker-controlled span attribute keys | Same filter + null prototype | `observability/src/scrub.test.ts` — "never pollutes Object.prototype" |

### D. Secret leaks
| # | Bug | Fix | Proof |
|---|---|---|---|
| D1 | Redis credentials could reach an error message | `redactRedisUrl` + `redactSecrets`; queue construction errors are redacted | `workflow/src/index.test.ts` — "credential redaction" |
| D2 | `SENSITIVE_KEY` missed `cookie`, `private_key` | Pattern extended; values are length-bounded | `observability/src/scrub.test.ts` — "redacts secrets, cookies and private keys by key name" |
| D3 | `.gitignore` did not cover key material | Added `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `.env.*.local` and a repo guard test | `runtime/src/repo-hygiene.test.ts` |
| D4 | Provider adapters could surface a credential via a malformed error body | Adapters validate the response body and never echo the key; existing secret-hygiene test retained | `model-gateway/src/index.test.ts` — "secret hygiene" |

### E. Silent numeric bypasses
| # | Bug | Fix | Proof |
|---|---|---|---|
| E1 | `policy/src/engine.ts` compared `spendUsd > remaining`; `NaN`/negative made it false and let over-budget spend through | Non-finite or negative budget context is denied | `policy/src/index.test.ts` — "budget context validation" |
| E2 | `model-gateway` `TokenBudget` accepted `NaN`/negative; `estimateTokens` accepted a bad `maxTokens` | Both validate; estimates are clamped | `model-gateway/src/security.test.ts` — "token budget validation", "rejects an invalid maxTokens" |

### F. Outbound request safety (SSRF)
| # | Bug | Fix | Proof |
|---|---|---|---|
| F1 | `model-gateway/src/transport.ts` fetched any URL (`http:`, `file:`, loopback, private ranges, `169.254.169.254`) | New `assertSafeOutboundUrl`: https only, no credentials in the URL, private/link-local/metadata hosts blocked, optional host allowlist, 30 s timeout; localhost allowed only behind an explicit dev flag | `model-gateway/src/security.test.ts` — "outbound request guard (SSRF defense)" |

### G. Untrusted external input
| # | Bug | Fix | Proof |
|---|---|---|---|
| G1 | Provider JSON was cast to an interface with no validation | Type-guarded: non-object bodies raise `ProviderError`; token counts go through `toFiniteInt`; embeddings are filtered to numbers | `model-gateway/src/security.test.ts` — "untrusted provider numbers" |
| G2 | PII/red-team regexes scanned unbounded text | Inputs are capped (`MAX_PII_SCAN_CHARS`, `MAX_REDTEAM_SCAN_CHARS`) before matching | `memory/src/index.test.ts` — "bounds the text scanned for PII"; `agent-runtime/src/adversarial.test.ts` — "bounds the scanned text" |

### H. Generated-product security (the point of the exercise)
| # | Bug | Fix | Proof |
|---|---|---|---|
| H1 | The generators emitted plans with no security requirement | `@buildasaas/architecture` now emits a `securityBaseline` (8 controls) and a gate `everyRequirementHasSecurityControl` fails if any requirement lacks a control | `architecture/src/pipeline.test.ts` — "emits a secure-by-default baseline covering every requirement" |

## 2. Secure-by-default checklist (emitted with every generated product)

Every generated product must satisfy all of these before its gate passes:

1. **Authz on every endpoint** — least privilege, no unauthenticated state change.
2. **Validated, bounded input** — schema-validated and length-capped at the boundary.
3. **No literal secrets** — values come from secret refs; nothing sensitive in code, logs or
   telemetry (telemetry is scrubbed; span attributes are key-filtered).
4. **Parameterized database access** — never string-built SQL.
5. **Secure cookies** — `Secure`, `HttpOnly`, `SameSite`; short-lived sessions with rotation.
6. **Explicit CORS** — no wildcard origins.
7. **Deny-by-default egress** — outbound network allowlisted; SSRF guards on every fetch.
8. **Pinned, scanned dependencies** — lockfiles; dependency scanning in CI.

## 3. Notes and non-goals

- The fixes are in-code with tests; no scanner/WAF dependency was added.
- The project API key lives in the gitignored `.env`; it is never committed (guard test) and never
  logged (redaction).
- This is a static/logic review, not a live red-team exercise; the adversarial layer that *would*
  run one (`@buildasaas/agent-runtime`) is tested separately in `docs/AGENTIC-MESH.md`.
