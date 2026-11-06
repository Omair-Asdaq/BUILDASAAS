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

**Not implemented, and not claimed:**

- **No real provider.** The only implementation is `SimulatedDeploymentProvider`, which changes nothing
  outside its own memory. There is no Dockerfile, IaC or CI deploy job in this repository to bind to, so
  a real provider must be written before this subsystem puts a release anywhere. `loadDeploymentConfig`
  refuses an unknown name rather than falling back.
- **No monitoring consumer.** A verified deployment emits `deployment.verified` with the signal and KPI
  to watch, and a failed or unknown one raises an alert through the existing `AlertSink`. The alert
  consumer exists now (Phase 5: `apps/worker/src/remediation-job.ts` schedules
  `packages/operations/src/remediation.ts`), so an alert is read and a **rollback can be attempted** —
  but only when the loop's own action is allowlisted, the kill switch is off, the breaker is closed, and
  a recorded approval names both the alert and the operation. Nothing here *proves* an operator sees the
  alert: `NOTIFY_WEBHOOK_URL` posts each alert to a webhook, but whether anyone reads it is the
  deployment's to arrange (R26, R40 partially closed; see `docs/SYSTEM-RISKS.md`).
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

Unset, the worker registers nothing deployment-related and a deployment stage is a missing handler,
which fails loudly — the same fail-closed shape as `WORKER_HANDLERS`.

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

### 7.3 From a build to a release

A reviewed build becomes a running service without anyone copying files by hand, and without the build
gaining any authority to deploy:

1. **The build asks to be released.** A build run carries a fifth stage, `package`, after `review`: the
   console adds it when "Release it after the review passes" is ticked (`agentPathStages(task, { release:
   true })`), and every build an approved research scope starts carries it where the worker releases.
2. **Only a reviewed build is packaged.** The `package` stage (`apps/worker/src/release.ts`) reads the
   run's own event log and refuses unless its `review` stage succeeded. That record is the release's
   `verification`, consumed rather than re-run.
3. **The image is built offline.** `DockerImageBuilder` (`packages/deployment/src/image-builder.ts`) runs
   `docker build --network none` on the run's workspace, using the workspace's own `Dockerfile` or
   `RELEASE_DOCKERFILE` or the default Node image, written **outside** the workspace so the reviewed tree
   is the build context unchanged. The tag is `<RELEASE_IMAGE_REPOSITORY>:<build run id>` and the digest is
   the image id: the two things the Compose provider checks a running container against.
4. **A release run asks to deploy it.** The stage queues run `release-<build run id>` (a fixed id, so a
   redelivered stage cannot queue a second deployment) with one stage whose action is `request_deploy` on
   `deployment:<projectId>:<environment>`: a request, not a deploy. Its handler is the ordinary deployment
   stage, so `DeploymentService` asks the four authorization questions on `deploy` — policy, the
   environment authority, a recorded approval, substantiated trust — then verifies the running release and
   keeps the record a rollback returns to.
   The deployment handler **binds that label itself**: `deploymentBinding` derives
   `request_deploy`/`request_rollback` and `deployment:<projectId>:<environment>` from the stage's own
   target params, and the executor refuses a stage labelled anything else before policy, approval, the
   effect claim and the handler — so a release request cannot be relabelled as a cheaper action, and one
   naming another project or environment is refused rather than passed to the service. Both producers use
   one function (`releaseRequestResource`), so the queueing side and the binding cannot drift. A
   hand-written release request still naming the older `deployment:<projectId>/<environment>/<service>`
   label is now refused; only this file's own producer built it in this repository.

| Variable | Meaning |
|---|---|
| `RELEASE_PROJECT_ID` | the deployment project builds are released to; unset, no `package` stage is registered |
| `RELEASE_SERVICE` | the service in that project — required with the project |
| `RELEASE_ENVIRONMENT` | `staging` by default; `DEPLOYMENT_ENVIRONMENTS` still decides whether it is allowed |
| `RELEASE_IMAGE_REPOSITORY` | the repository images are tagged in; default `buildasaas/app` |
| `RELEASE_DOCKERFILE` | a Dockerfile for workspaces that bring none; read at boot, a missing file is refused |
| `RELEASE_PUSH` | `1` pushes each image to the registry its repository names; refused for a bare name like `app` |

The worker refuses to boot with `RELEASE_PROJECT_ID` but without `DEPLOYMENT_PROVIDER` and
`AGENT_PATH_ROOT`. The policy must allow `package` and `request_deploy` as well as `deploy`. With
`RELEASE_PUSH=1` it must also allow `egress`: the push is authorized as `egress` on the registry host the
repository names (`ghcr.io` for `ghcr.io/org/app`; `docker.io` for a reference with no registry part) and
is refused before the build, so an operator who enables a push without granting `egress` sees the stage
fail with that resource named rather than a silent image in the wrong place.

Without `RELEASE_PUSH` the image lives in the worker host's Docker, so the Compose target must run on that
same host. With it, the image is pushed after it is built (the host's Docker must already be logged in to
the registry) and a target elsewhere pulls it by tag. The release's digest is the image id, which a push
and a pull preserve, so the provider's identity check holds on the other host too.

## 8. Rolling out a worker build (including across `0019_effect_claim_owner` and `0021_stage_effect_epoch_guard`)

**Migration ordering limitation (FA-097):** API, orchestrator, and worker startup can each apply
database migrations automatically. The worker performs its queue drain check **after** its migrations,
so that check cannot protect an older process from a migration already applied by any of these
services. Before starting any new-version service or other migration runner against an existing
database, stop incompatible old API, orchestrator, and worker processes and let their in-flight work
finish. Confirm no other process can apply migrations or restart an old consumer during the
transition. This is a manual operational requirement; automatic pre-migration coordination is not
implemented. A mixed-version rollout has not been verified.

For an existing `stage_effect` table with migration `0021` still pending, current service bootstraps
now refuse to apply any migrations unless `MIGRATION_EFFECT_EPOCH_DRAINED=1` is set. Set it only after
the preceding drain has actually been established, and remove it afterward. A fresh database with no
`stage_effect` table does not require it. This is an operator attestation, not a queue probe or a fence:
it cannot prevent an old process from restarting, and old migration runners can bypass this guard.
If a first installation fails after creating `stage_effect` but before recording `0021`, it will also
require the attestation after verifying no incompatible writers exist.

A worker of this build refuses to start consuming while the queue is not drained
(`apps/worker/src/drain.ts`): it reads the number of connected consumers and `active` jobs, and
refuses when either is above zero, naming both counts and what to do. The check is enforced while the
epoch stored in `worker_epoch` differs from the build's `EFFECT_CLAIM_EPOCH` — the ledger's own
`EFFECT_WRITE_EPOCH`, so the boot-time boundary and the database guard move together — and the build
records its epoch once the check passes, so a second replica of the same build starts normally.
`WORKER_DRAIN_CHECK=always` re-checks on every boot.

Order, for any rollout and mandatory across `0019_effect_claim_owner` and
`0021_stage_effect_epoch_guard`:

1. **Stop incompatible old services and migration runners.** Let worker jobs finish and ensure no
   old consumer or incompatible API/orchestrator remains able to use the database.
2. **Start the new build only after the manual drain.** A refusal is the expected outcome if a job is still `active` (a killed
   worker holds its lock until it expires) or a consumer is still connected; the message names which.
3. **Scale out** once it is up. Later boots skip the check because the epoch is now this build's.

Why it matters here: a pre-`0019` worker's `complete`/`release` does not filter `owner_token`, so it
can finish or delete a claim a token-aware worker owns, and the effect then stands for the wrong
attempt. `0021_stage_effect_epoch_guard` is the second half of the same boundary: the `stage_effect`
table now refuses every INSERT, UPDATE and DELETE whose session does not attest `buildasaas.effect_epoch`
= `0021_stage_effect_epoch_guard`, and only a build carrying that epoch (through
`PostgresEffectLedger`, which sets it with `SET LOCAL` inside each write's transaction) sets it. So a
rolled-back binary does not merely share the queue — its claim raises before the effect body runs, which
is why a rollback to a pre-`0019` build is refused at the database rather than only discouraged.

What that does **not** buy: it is an attestation, not a fence. A writer that deliberately sets the
setting, or a role that owns `stage_effect` and can `DROP TRIGGER`, is not stopped; and it does not make
a *live-system* effect idempotent (`docs/final-audit/09-FENCING-TRADEOFFS.md`). Removing the guard is a
schema decision — `DROP TRIGGER stage_effect_epoch_guard ON stage_effect` — not a redeploy, and it
re-opens FA-049.
Stalled claims an old generation left behind are not resolved automatically — see the operator
recovery path in `docs/DATA-MODEL.md` §2 and `docs/API.md`.

Migration `0027_approval_latency_bigint` widens `approval.latency_ms` to avoid overflow after roughly
24.8 days. Migrations run automatically on service boot. Plan a coordinated rollout: stop older API and
worker processes that read approvals before any new process applies the migration, because older code
expects the PostgreSQL driver to return an integer as a JavaScript number, while bigint is returned as a
string. The DDL takes a table lock. Before rollback, check whether stored values exceed the 32-bit range;
they cannot be safely narrowed to integer without an explicit data-handling plan. The full migration chain
and mixed-version rollout have not been rehearsed for this change.

The pending-approval creation fix also requires a coordinated worker rollout: drain all older worker
processes before starting the new version. Older and custom writers that do not take the advisory lock
can still create duplicate pending approvals. Existing duplicates are not automatically reconciled.
New worker-created approval rows and raised events commit together; custom or older writers may not.
Webhook notification follows commit and is best effort, not durable delivery. See FA-068 and FA-070.

## 9. Tests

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

That suite exercises the **provider**, not the subsystem. `scripts/rehearse-deployment-compose.mjs`
drives `DeploymentService` over the same provider and records the whole path — deploy by digest,
verify, roll back with `rollbackOf`, and three non-success directions — against a disposable Compose
project, the real Postgres store and the real event chain (`docs/final-audit/evidence/deployment-rehearsal-2026-11-01/`).
It is a local Compose rehearsal and is not CI coverage.

**Caveat on the gated suite's teardown.** `docker-compose.integration.test.ts` passes and then fails to
remove the stack it created: its `afterAll` runs `docker compose down` **without** `RELEASE_IMAGE`, and
the fixture declares `image: ${RELEASE_IMAGE}`, so Compose refuses the project
(`service "web" has neither an image nor a build context specified`) — with `stdio` ignored and the exit
code discarded. Each run leaves one `buildasaas-dep-<epoch>` container and its network behind. Pass the
image to the teardown (`{ ...process.env, RELEASE_IMAGE: IMAGE_A }`) and assert `down`'s exit code; until
then, remove the leftovers by project label (`docker ps -aq --filter label=com.docker.compose.project=…`).
Evidence and the reproduction: `docs/final-audit/evidence/deployment-rehearsal-2026-11-01/06-gated-suite-teardown.txt`.
