# Deploy from the console: one live deploy, and the gate chain exercised

Status: **executed**. This is what a console-requested deploy of a generated product actually did on
2026-12-05, on the host stack (worker with the Docker socket), not what the code is expected to do.

Every figure below is an observed record: a deployment row, an approval row, an HTTP response. Where a leg
was refused, the refusal is quoted. Nothing here is a projection.

## 1. What was deployed

| | |
|---|---|
| Source run | `run-slugify-1796400154277` (product `slugify-live`, `kind=build`, `actor=operator`, `status=succeeded`) |
| Workspace | `C:\Users\abort\Desktop\projectts\buildasaas-workspace\runs\run-slugify-1796400154277-be767730a5e1a73a\workspace` |
| What the run built | a dependency-free ES module (the slugify function) with a `node:test` suite — verified: `accepted (2 advisory finding(s))` |
| Release run (the deploy) | `deploy-32c83bf6-497b-406d-b19d-3b2b3b6d31f5` (`kind=release`, two stages: `build-image`, `deploy`) |
| Deployment id | `cf793805-495f-4bb2-8a46-76a580d6fe00` |
| Image built | `buildasaas-products/slugify-live/product:run-slugify-1796400154277-be767730a5e1a73a-0f90fe43da94` |
| Recorded endpoint | `127.0.0.1:32769` (the loopback port the provider observed on the container) |
| Final state | `succeeded` — `verified: identity=passed, health=passed, smoke=not-run` |

The deploy ran the **run's built product**, never BUILDASAAS's own images: `build-image` packaged
`run-slugify-1796400154277`'s workspace into `buildasaas-products/slugify-live/product:…`, and the `deploy`
stage shipped that image under `fromRun: true`.

## 2. The gate chain, exercised on the real path

### 2a. Policy refusal — `deploy` absent from `POLICY_ALLOWED_ACTIONS`

`POLICY_ALLOWED_ACTIONS=read,write,test,generate,sandbox_exec,egress,web_fetch` (no `deploy`), worker restarted.

```
POST /api/runs/run-slugify-1796400154277/deploy -> 202 {"runId":"deploy-2e7a5d7f-…","sourceRunId":"run-slugify-1796400154277","productId":"slugify-live"}
run deploy-2e7a5d7f-…: pending -> running -> failed
run.finished reason: "deny-by-default: action 'deploy' is not allowed"
stage decisions:
  stage.succeeded key=build-image  detail="built buildasaas-products/slugify-live/product:… (sha256:6f9c45ff31d0) from run 'run-slugify-1796400154277'"
  stage.denied    key=deploy       detail="deny-by-default: action 'deploy' is not allowed"
deployment records: []
RESULT: refused before the deployment stage — the stage itself was denied
```

**The observation that matters:** the deploy was **refused, never silently allowed.** `build-image` ran and
produced a real image; the `deploy` stage was **denied by the policy** and the deployment stage never
executed, so no deployment record was written and nothing reached the provider. That is the fail-closed
direction.

### 2b. Policy refusal at the deployment service — environment capability

`POLICY_ALLOWED_ACTIONS` **with** `deploy`; `DEPLOYMENT_ENVIRONMENTS=development` (the request asks for
`staging`). The executor's own stage gate was approved so the deployment service was actually reached.

```
executor stage gate (approval 1 of 2): {"id":"cb580839-…","operations":["deploy on slugify-live:staging"]} -> approved
run deploy-976343f6-…: running -> failed
run.finished reason: "deployment 255325e5-4032-455b-8fa1-ebe207eb643b was rejected: 'operator' is not authorised for environment 'staging' (authorised: development)"
deployment records: [{"deploymentId":"255325e5-4032-455b-8fa1-ebe207eb643b","state":"rejected","reason":"'operator' is not authorised for environment 'staging' (authorised: development)","endpoint":null}]
RESULT: the deployment was refused and recorded `rejected` — never silently allowed
```

**The observation that matters:** a deploy the principal is not authorised for is recorded **`rejected`**, a
distinct state, not a silent allow and not `failed` (nothing was attempted). This is the second refusal path,
deeper than policy — the environment capability.

Restoring `DEPLOYMENT_ENVIRONMENTS=staging` lets it proceed (§2c below).

### 2c. No approval → `blocked`; approved → `succeeded`

`POLICY_ALLOWED_ACTIONS` includes `deploy`; `DEPLOYMENT_ENVIRONMENTS=staging`; no approval pre-recorded.

```
executor stage gate (approval 1 of 2): {"id":"5f143773-…","operations":["deploy on slugify-live:staging"]} -> approved
deployment cf793805-495f-4bb2-8a46-76a580d6fe00: blocked
  reason: "irreversible action 'deploy' requires confirmation; no approval is recorded for this deployment"
approvals pending for the release run: [{"id":"e8df66c2-…","gateKey":"deployment","operations":["deploy product to staging"]}]
approval e8df66c2-8751-4ec3-b00a-0a3f0664686d -> approved (actor=operator)
deployment cf793805-…: blocked -> deploying -> succeeded
  reason: "verified: identity=passed, health=passed, smoke=not-run"
  endpoint: {"host":"127.0.0.1","port":32769}
RESULT: no approval -> blocked; approved -> deployed and verified
```

**The observation that matters:** with **no approval**, the deployment settled **`blocked`** — waiting on a
human, not failed — and the approval the inbox raised named exactly **`deploy product to staging`**
(`approvalOperation`, `service.ts:102-107`). Approving that id let the **same record** proceed:
`blocked → deploying → succeeded`, verified against the environment
(`identity=passed` means the container is running the release's digest, `health=passed`).

### The three gates, each separately observed

| Gate | Answered by | Observed |
|---|---|---|
| policy authorizes `action: 'deploy'` on resource `<projectId>:<environment>` | `PolicyEngine` (`service.ts:606-611`) | §2a: `deny-by-default: action 'deploy' is not allowed` at the stage; §2b: the service reached and refused for capability |
| approval names `deploy <service> to <environment>` | `approvalOperation` (`service.ts:102-107`) + `coveringApproval` | §2c: the raised approval's operation was literally `deploy product to staging` |
| `DEPLOYMENT_ENVIRONMENTS` permits the environment | `EnvironmentAuthority` (`main.ts`) | §2b: `'operator' is not authorised for environment 'staging' (authorised: development)` |

## 3. The product, through the API proxy at `/apps/slugify-live/`

```
GET /apps/slugify-live/slugify.js
  -> 200 text/javascript
     export function slugify(text) { return String(text ?? '').toLowerCase()… }
PASS — the product's own file is served through /apps/slugify-live/

GET /apps/slugify-live/
  -> 404 text/plain "not found: /index.html"
PASS — the product root is forwarded as the product answers it (this product is a library, not an HTTP server)

GET /apps/no-such-product/
  -> 404 {"error":"no succeeded deployment is serving product 'no-such-product'", …}
PASS — a project with no succeeded deployment is 404 with a reason

POST /apps/slugify-live/
  -> 405 {"error":"method POST is not proxied to a product","allowed":"GET,HEAD", …}
PASS — a write is refused with the methods the proxy forwards

GET /apps/slugify-live/slugify.js (no token)
  -> 401
PASS — a request without the operator token is 401
RESULT: the proxy path is proven
```

### The honest limit: this product has no page to serve

`run-slugify-1796400154277` built a **library** (the slugify module with a `node:test` suite), not an HTTP
application. The image `build-image` produced is real and runs, and the operator-owned server it carries
serves the product's files — verified by `GET /apps/slugify-live/slugify.js` returning the module's source
through the proxy. There is **no `index.html`** in that workspace, so `/apps/slugify-live/` correctly
returns the product's own `404 not found: /index.html`. That is not a proxy fault: it is the truth about
this product, and the proxy reports what the product said instead of inventing a page.

A run that produces a static page — for example `run-38a68b99-f8d9-43e4-bfd6-c2bda1b492c6`
(`tictactoeforyou`) — would serve `/` from the same image recipe. That run was **not** deployed here, because
the plan named this one target; the proxy path is proven against what this product genuinely serves.

## 4. Reproduction

```bash
# containers up; host stack (the worker needs the Docker socket for the provider)
docker compose up -d postgres redis egress-proxy
pnpm start

# the deploy, through the console's own route
curl -X POST http://127.0.0.1:8787/api/runs/run-slugify-1796400154277/deploy \
  -H "Authorization: Bearer $API_TOKEN" -H 'Content-Type: application/json' \
  -d '{"service":"product","environment":"staging"}'

# the approvals the engine raised, and the decision
curl http://127.0.0.1:8787/api/approvals -H "Authorization: Bearer $API_TOKEN"
curl -X POST http://127.0.0.1:8787/api/approvals/<id>/decision \
  -H "Authorization: Bearer $API_TOKEN" -H 'Content-Type: application/json' \
  -d '{"outcome":"approved","rationale":"the staging deploy of the run'"'"'s built product is approved"}'

# the record, and the product through the proxy
curl http://127.0.0.1:8787/api/projects/slugify-live/deployments -H "Authorization: Bearer $API_TOKEN"
curl http://127.0.0.1:8787/apps/slugify-live/slugify.js -H "Authorization: Bearer $API_TOKEN"
```
