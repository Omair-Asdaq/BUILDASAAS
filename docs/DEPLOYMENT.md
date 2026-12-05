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
as passing (R51: a skip is not a pass). In **production** a missing smoke check is recorded `unknown`
instead, so the deployment reads `unresolved` rather than `succeeded`: behaviour that was never checked is
not verified there. Lower environments record the gap without blocking on it.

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

**Implemented — and what is still not claimed:**

- **A real provider and a real image builder.** `docker-compose` deploys a release image and observes
  it by digest; `simulated` changes nothing outside its memory. With `IMAGE_BUILD_ROOT`,
  `IMAGE_BUILD_DOCKERFILE` and `IMAGE_BUILD_REPO`, the `build-image` stage packages a run's reviewed
  workspace into a local Docker image. It uses an operator-owned Dockerfile outside the workspace,
  stages the context, excludes `node_modules`/`.git`/build output, passes no build args, builds with
  `--network none` by default, and cross-checks the `--iidfile` digest with `docker image inspect`.
  A deploy stage with `fromRun: true` reads that recorded image and refuses a caller-supplied
  release. **Not implemented:** a registry push, a remote builder, or a canary/progressive rollout.
  The image is local to the daemon that built it; a deployment host needs the same image available.
- **No monitoring consumer.** A verified deployment emits `deployment.verified` with the signal and KPI
  to watch, and a failed or unknown one raises an alert through the existing `AlertSink`. The alert
  consumer exists now (Phase 5: `apps/worker/src/remediation-job.ts` schedules
  `packages/operations/src/remediation.ts`), so an alert is read and a **rollback can be attempted** —
  but only when the loop's own action is allowlisted, the kill switch is off, the breaker is closed, and
  a recorded approval names both the alert and the operation. Nothing here *proves* an operator sees the
  alert: there is still no notification channel (R26, R40 partially closed; see `docs/SYSTEM-RISKS.md`).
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
| `DEPLOYMENT_PROVIDER` | required to run deployment stages; `simulated` or `docker-compose`. An unknown name is refused |
| `DEPLOYMENT_ACTOR` | the principal deployments act as — required, so a deployment never acts anonymously |
| `DEPLOYMENT_PROVENANCE_ID` | the provenance that substantiates that principal's trust; absent, no deploy is authorised |
| `DEPLOYMENT_ENVIRONMENTS` | comma-separated environments this principal may deploy into; absent, none |
| `DEPLOYMENT_STAGES` | comma-separated stage keys that run deployments; default `deploy` |
| `DEPLOYMENT_COMPOSE_FILE` | the Compose file the `docker-compose` provider drives — required for that provider |
| `DEPLOYMENT_COMPOSE_SERVICE` | the service in that file that runs the release — required for that provider |
| `DEPLOYMENT_COMPOSE_PROJECT` | the Compose project name, so one target's containers never collide with another's |
| `DEPLOYMENT_COMPOSE_BEHAVIOURAL_CHECK` | comma-separated argv run **inside** the container after the health check |
| `IMAGE_BUILD_ROOT` | the run root (the agent path's root); build/artifacts live under `runs/<segment>` |
| `IMAGE_BUILD_DOCKERFILE` | an operator-owned Dockerfile **outside** every run workspace |
| `IMAGE_BUILD_REPO` | image repository prefix, e.g. `registry.internal/buildasaas` |
| `IMAGE_BUILD_CONTEXT_ROOT` | where staged contexts/iidfiles are written; default `<root>/build-context` |
| `IMAGE_BUILD_NETWORK` | `none` (default) or `default` — an explicit choice to allow build-time network |
| `IMAGE_BUILD_STAGES` | comma-separated build stage keys; default `build-image` |

Unset, the worker registers nothing deployment-related and a deployment stage is a missing handler, which
fails loudly — the same fail-closed shape as `WORKER_HANDLERS`.

The `api` and `worker` services in `docker-compose.yml` set `DEPLOYMENT_PROVIDER: ''` explicitly. `.env`
configures the docker-compose provider for the **host** stack, where the Docker socket is; the containers
have none, so inheriting it would give them a deploy stage whose every provider call fails. Empty is the
honest setting: the containerised console reports deploy as unavailable rather than offering a button that
cannot work.

### 7.0 Deploying from the console

`POST /api/runs/:id/deploy` (docs/API.md) is the launch path, and it is deliberately thin: it enqueues one
`release` run whose two stages are `build-image` and `deploy`, built by `deployStages()` in
`packages/contracts`. Everything that decides whether the deploy happens is unchanged and downstream of it:

| Gate | Where it is decided |
|---|---|
| the run may be shipped at all | the route refuses a run that is not `succeeded`; `build-image` refuses one with no accepted, independent review |
| the image is the run's own | `deploy` carries `fromRun: true`, so it reads the image `build-image` recorded and refuses a caller-supplied release |
| the action is allowed | `PolicyEngine`, on `action: 'deploy'`, `resource: '<projectId>:<environment>'` — the same request `DeploymentService` builds for itself |
| the principal may deploy *here* | `DEPLOYMENT_ENVIRONMENTS` |
| a human confirmed it | an approval naming `deploy <service> to <environment>`, read from the approval records for the run |

A deploy that reaches the approval gate is recorded `blocked`, raised in the operator's inbox, and resumed
on approval; a deploy the policy refuses is recorded `rejected` and never reaches the provider. The console
adds a request path, not a bypass.

The release's address is recorded when it is put in place: `endpoint_host · endpoint_port`, from
`docker inspect` of the container's published binding (migration `0022_deployment_endpoint`). Only a
loopback binding is recorded — a generated product is untrusted code, so an address on any other interface
is reported as no endpoint at all. The console proxies the product at `/apps/<projectId>/` from that
record (docs/API.md), so nothing is published on a second port and no port is ever guessed.

### 7.1 The `docker-compose` provider (Phase 4)

A real mechanism behind the same boundary: preflight, the four authorization questions, verification and
reconciliation are unchanged. It brings the service up on the release's image and reports what is
actually running.

- The release names the image. `ReleaseIdentity.source` is documented as an immutable origin (a commit
  SHA, an image digest, a build id), so it is the image reference; a deployment whose releases carry
  something else injects `imageForRelease`.
- The service image is passed to Compose as **`RELEASE_IMAGE`** on every invocation, so the Compose file
  stays release-agnostic:

  ```yaml
  services:
    web:
      image: ${RELEASE_IMAGE}
      healthcheck:
        test: ["CMD", "true"]
  ```

- `deploy` runs `docker compose -f <file> -p <project> up -d --no-build <service>`. `--no-build` is
  load-bearing: this provider deploys an **artifact**, never source.
- `capabilities().rollback` is **`redeploy-artifact`**, so a rollback is a *new* deployment that reaches
  the old state — never recorded as an atomic switch. `idempotentDeploy` is `true`: Compose reconciles to
  the requested image, which is what lets a lost acknowledgement be recovered by asking again.
- **Unreachable is deferred, not failed.** Docker absent, a Compose failure, or an inspect that does not
  answer throws a plain error, so the outcome stays *unknown* and the reconciler resolves it. A
  `ProviderRejection` is reserved for a definite refusal, which this provider never claims.
- `verifyDeployment`'s identity check works because `observe` returns the **requested** release identity
  when the requested image is the one running — so "deployed" is confirmed from the environment, not
  from the exit code of the command that asked for it. When a different image is running, it reports
  `other-release` and the identity check fails.

### 7.2 The manual procedure

```bash
# 1. one Compose file per target; the image is supplied at deploy time
export DEPLOYMENT_PROVIDER=docker-compose
export DEPLOYMENT_ACTOR=agent:devops
export DEPLOYMENT_ENVIRONMENTS=staging
export DEPLOYMENT_COMPOSE_FILE=./compose.staging.yml
export DEPLOYMENT_COMPOSE_SERVICE=web
export DEPLOYMENT_COMPOSE_PROJECT=myapp-staging
export DEPLOYMENT_COMPOSE_BEHAVIOURAL_CHECK=wget,-q,-T,5,-O-,http://127.0.0.1:3000/healthz

# 2. put a release in place and verify it (the deployment stage does both)
docker compose -f "$DEPLOYMENT_COMPOSE_FILE" -p "$DEPLOYMENT_COMPOSE_PROJECT" \
  up -d --no-build "$DEPLOYMENT_COMPOSE_SERVICE"          # with RELEASE_IMAGE=<image> exported
docker compose -f "$DEPLOYMENT_COMPOSE_FILE" -p "$DEPLOYMENT_COMPOSE_PROJECT" \
  ps -q "$DEPLOYMENT_COMPOSE_SERVICE"                      # the container id: the provider handle
docker inspect --format '{{.Config.Image}}' <container>    # what is running, by image

# 3. roll back = re-apply the previous image (a redeploy, not a switch)
RELEASE_IMAGE=<previous-image> docker compose -f "$DEPLOYMENT_COMPOSE_FILE" \
  -p "$DEPLOYMENT_COMPOSE_PROJECT" up -d --no-build "$DEPLOYMENT_COMPOSE_SERVICE"

# 4. tear down
docker compose -f "$DEPLOYMENT_COMPOSE_FILE" -p "$DEPLOYMENT_COMPOSE_PROJECT" down -v --remove-orphans
```

## 8. Tests

```bash
pnpm --filter @buildasaas/deployment test        # unit + 7 Postgres integration
pnpm --filter @buildasaas/worker test            # the sweep job's wiring
pnpm verify:db                                   # the integration suite, with services
DEPLOYMENT_DOCKER=1 pnpm --filter @buildasaas/deployment test   # the real Compose provider
```

The suite covers the happy path, an invalid/mutable release, an unverified release, an unauthorized
environment, a policy denial, an unsubstantiated trust claim, approval blocking and resumption, provider
rejection, provider timeout, lost acknowledgement (and its reconciliation), an unanswerable health
check, a target running the wrong release, rollback by traffic switch, rollback by redeploy, rollback
refusal, rollback that does not verify, the audit payloads, project isolation, and the retry table.

The `docker-compose` provider has its own unit suite (with a fake command runner: deploy, observe by
image, health with and without a behavioural check, and every deferred path) and a Docker-gated
integration suite (`docker-compose.integration.test.ts`) that deploys two real releases, verifies one by
identity/health/behaviour, observes `other-release` for the other, and re-applies a previous image.
