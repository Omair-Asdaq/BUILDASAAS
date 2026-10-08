# Deployment

Status: implemented, tested, and locally verified against Postgres. **Not** wired to a real deployment
mechanism — see §6, which is the honest limit of this subsystem today.

A deployment puts an **immutable, already-verified release** into an environment, establishes what the
environment actually ended up running, and leaves an auditable record. It is not a build system, not an
IaC engine, and not a general shell: everything it needs from a deployment mechanism is stated in one
interface, and nothing provider-specific reaches the subsystem.

## 1. Where it sits

```
orchestrator  →  run (queue + worker)  →  deployment stage  →  DeploymentService  →  provider  →  target
```

It reuses the existing spine rather than adding a parallel one:

| Reused | For |
|---|---|
| `RunExecutor` + `StageHandler` (`WORKER_HANDLERS` / `deploymentStageHandlers`) | executing a deployment as a stage of a run |
| `EffectLedger` | at-most-once for the stage body, as for every other effectful stage |
| `PolicyEngine` | deny-by-default authority, kill switches, `pauseDeploy`, and the `live-system` trust rule |
| `ApprovalGate` / `PostgresApprovalStore` | the human confirmation an irreversible action requires |
| `EventSink` (hash-chained `event_log`) | the audit trail |
| `Tracer`, `AlertSink`, `KPI.deployFailures` | the monitoring handoff |
| the `reconcile` → `reconcile-job` pattern | resolving uncertain outcomes on a schedule |
| `PostgresProvenanceStore` | resolving trust from recorded provenance |

## 2. The lifecycle

`requested → (blocked | rejected | preparing → deploying → verifying) → succeeded | failed | unresolved`
and, for a rollback, `rollback_pending → rolled_back`.

- **`blocked`** — waiting on a human. Not a failure, and not terminal: the same record resumes.
- **`rejected`** — refused before any provider call (no authority, or preflight failed). Nothing was
  attempted, so calling it `failed` would assert something about the environment nobody established.
- **`unresolved`** — the provider did not answer, or answered that it does not know. Deliberately **not**
  terminal: a deployment's provider can be asked again, so the sweep may still settle it. (A *run*
  treats `unresolved` as final because there is nobody left to ask; a deployment has somebody.)
- **`succeeded` / `rolled_back`** — only after the environment was verified against the release digest.

## 3. Authorization

Four questions, answered separately, none of them from content:

1. **Policy** (`PolicyEngine`) — allowlisted? kill switch? `pauseDeploy`? A `deploy`/`rollback` is
   `live-system`, so it is refused unless its trust is substantiated.
2. **Environment capability** (`environments`) — *which* environments this principal may deploy into.
   Policy keys on the action, so it cannot tell staging from production; this can. Configured from
   `DEPLOYMENT_ENVIRONMENTS` today because the repository has no capability store to resolve it from.
3. **Approval** (`approvals`) — read from the approval records for the run, and the record must name the
   operation. "Approved something" is not "approved this".
4. **Trust** (`resolveProvenance`) — the request's `trustLabel` is a *claim*; `trusted` is honoured only
   when a provenance row recorded by this deployment says so. Absent a resolver, nothing is trusted and
   every deploy is refused (R18–R20).

A stage's params say *what* and *where*. There is no path from params to authority: an instruction
inside a release field or a service name changes nothing.

## 4. Verification (why an exit code is not enough)

`verifyDeployment` checks, in increasing strength: the **release identity** the provider reports is
running (digest compared), the provider's **health** answer, and an optional injected **smoke check**.
A check that cannot be performed is `unknown`, never `failed` — not being able to ask is not evidence
that the answer is no. A smoke check that is not configured is recorded `not-run` and is **not** counted
as passing (R51: a skip is not a pass).

## 5. Uncertain outcomes

A provider that answered "no" is a `ProviderRejection` → `failed`. Anything else (timeout, dropped
connection, crash) → `unresolved`, and the record is left for reconciliation. The subsystem never
re-deploys to find out:

- **Idempotency** — one in-flight deployment per `(project, environment, service, release, digest)`,
  enforced by a partial unique index. A repeat reports the recorded outcome; an already-`succeeded`
  deployment is never re-deployed; a `failed`/`rejected` one (which never touched the environment) may
  be attempted again. The loser of a race reports the winner's record.
- **Reconciliation** (`reconcileDeployments`) asks the provider **by target**, not only by handle — which
  is what makes a lost acknowledgement recoverable. It resolves state, never work: a record that never
  left this side is `failed` (no effect could have been issued); a target running the expected digest is
  `succeeded`; a target running something else, or reporting no such deployment, is `failed`; a provider
  that cannot be reached is **deferred**, not invented.

Retry classification is a table, not a habit (`retryClassOf`): reads are retryable; a deploy is
idempotent only if the provider says so, otherwise it requires reconciliation first.

## 6. Rollback, and what this is not

Rollback is performed only as the provider actually supports it — `traffic-switch` where a real
traffic switch exists, otherwise a **new deployment of a known-good artifact**, recorded as
`redeploy-artifact` so it is never read as an atomic rollback (R25). A provider with no rollback
capability is refused rather than faked, and `rolled_back` is written only after the resulting state is
verified. `rollback` is a `live-system` action in policy, so it needs its own authorization.

**Not implemented, and not claimed:**

- **No real provider.** The only implementation is `SimulatedDeploymentProvider`, which changes nothing
  outside its own memory. There is no Dockerfile, IaC or CI deploy job in this repository to bind to, so
  a real provider must be written before this subsystem puts a release anywhere. `loadDeploymentConfig`
  refuses an unknown name rather than falling back.
- **No monitoring consumer.** A verified deployment emits `deployment.verified` with the signal and KPI
  to watch, and a failed or unknown one raises an alert through the existing `AlertSink`. Nothing
  consumes that alert yet (R26, R40), so "nobody observes subsequent failure" remains open.
- **No feature-toggle system.** R30 is answered by reusing the existing kill switch: a kill switch
  scoped to product or global makes the policy decision a denial before the provider is reached.
- **No canary or progressive rollout.** `strategy` is recorded from the release plan and never
  interpreted; the provider would have to drive a staged rollout itself.
- **Environment authority is configuration.** `DEPLOYMENT_ENVIRONMENTS` is the smallest mechanism that
  makes the development/production distinction real; a deployment with a capability store should resolve
  it from there instead.

## 7. Configuration

| Variable | Meaning |
|---|---|
| `DEPLOYMENT_PROVIDER` | required to run deployment stages; currently only `simulated` is implemented |
| `DEPLOYMENT_ACTOR` | the principal deployments act as — required, so a deployment never acts anonymously |
| `DEPLOYMENT_PROVENANCE_ID` | the provenance that substantiates that principal's trust; absent, no deploy is authorised |
| `DEPLOYMENT_ENVIRONMENTS` | comma-separated environments this principal may deploy into; absent, none |
| `DEPLOYMENT_STAGES` | comma-separated stage keys that run deployments; default `deploy` |

Unset, the worker registers nothing deployment-related and a deployment stage is a missing handler,
which fails loudly — the same fail-closed shape as `WORKER_HANDLERS`.

## 8. Tests

```bash
pnpm --filter @buildasaas/deployment test        # 34 unit + 7 Postgres integration
pnpm --filter @buildasaas/worker test            # the sweep job's wiring
pnpm verify:db                                   # the integration suite, with services
```

The suite covers the happy path, an invalid/mutable release, an unverified release, an unauthorized
environment, a policy denial, an unsubstantiated trust claim, approval blocking and resumption, provider
rejection, provider timeout, lost acknowledgement (and its reconciliation), an unanswerable health
check, a target running the wrong release, rollback by traffic switch, rollback by redeploy, rollback
refusal, rollback that does not verify, the audit payloads, project isolation, and the retry table.
