# Policy & Governance — Autonomous SaaS Builder

The system is **deny by default**. No side-effecting action executes unless the policy
engine returns `allow`. Actions classified as sensitive or irreversible require human
approval. Everything is audited.

## 1. The policy decision

Every side-effecting action is intercepted and evaluated:

```
authorize(actor, action, resource, context) -> PolicyDecision
```

`PolicyDecision.result` is one of:

| Result | Meaning |
|---|---|
| `allow` | execute immediately |
| `deny` | blocked; reason recorded |
| `require_approval` | block on a human gate (Temporal signal) before executing |

The decision, its reason, and its context are persisted as a `policy_decision` and an
`audit_event`.

## 2. Enforcement points

Policy is enforced at the boundaries, not left to agents:

1. **ModelGateway** — pre-call budget check; credential lease check; block on budget.
2. **Tool registry** — every tool call authorized before dispatch.
3. **Sandbox runner** — resource/egress limits; no host mounts.
4. **Git/deploy adapters** — push, release, and rollback require approval.
5. **Secrets broker** — issues short-lived, scoped leases only.
6. **DB/migration adapter** — dry-run + reversibility check before apply.
7. **Kill switch** — checked first on every action.

## 3. Human-controlled boundaries

These always require a human decision (irreversible, sensitive, or costly):

- Spending beyond a run/product/portfolio budget cap.
- Using or rotating credentials; accessing sensitive data.
- Pushing to shared branches; creating/merging PRs; publishing releases.
- Production deployments, migrations, and destructive operations (delete, drop, wipe).
- Legal/compliance obligations (terms, privacy, licensing, data retention).
- Disabling or overruling a safety control.
- Committing to or discontinuing a product in the portfolio.

## 4. Budgets

- Scopes: run, product, portfolio; each with `limit_amount`, currency, period.
- Every `model_call`, sandbox, and infra cost writes a `budget_entry`.
- Approaching a cap raises an alert; exceeding it blocks further spend and requests
  approval. No agent can raise its own budget.

## 5. Secrets

- A central broker holds provider keys and service credentials.
- Agents request a **lease**: scoped, short-lived, auditable.
- Secrets are never written to logs, prompts, artifacts, or the event log.
- Rotation and revocation are broker operations, themselves audited.

## 6. Irreversible-operation guards

- A curated allowlist defines irreversible actions.
- Each requires: explicit approval, a prior production snapshot, and a documented
  rollback/restore path.
- If validation fails after the operation, the system auto-restores the known-good
  state and opens an incident.

## 7. Sandbox isolation

- Untrusted/generated code, third-party dependencies, adversarial tests, and risky
  experiments run only in sandboxes.
- CPU/memory/time ceilings; network egress deny-by-default with allowlists.
- Pre/post snapshots enable restore. The control host is never a target of generated
  code.

## 8. Audit & compliance

- `audit_event` is append-only and hash-chained; tampering is detectable.
- Every decision links actor → action → resource → outcome → artifacts.
- Compliance posture (data handling, retention, licensing, privacy) is reviewed by the
  Security agent and recorded; findings are tracked to resolution.
- Data-flow inventory maps where PII lives, how it is redacted, and who may access it.

## 9. Kill switches

- Scope: `global`, `product`, or `agent`.
- When enabled, all matching actions are denied and in-flight work is paused or rolled
  back. Enabling/disabling a switch is itself an audited, approval-gated action.

## 10. Failure of governance

- A policy engine outage fails closed (deny), never open.
- Approval timeouts escalate to a human; they never auto-approve.
- Missing or malformed policy input is treated as `deny`.
