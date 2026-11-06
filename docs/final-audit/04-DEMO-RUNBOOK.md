# Engineering demonstration — observed 2026-10-30

**Current restriction:** The operator later restricted model use to DeepSeek V4.1 Flash and possibly
GLM 5.3 Flash. The Beam settings below document historical runs and are not authorized for a new run
under that instruction. A new two-family demonstration needs a verified provider model identifier,
availability and pricing for an allowed reviewer, compatible tool/JSON behavior, and a separately
approved live-evaluation budget. The $20 authorization for Command Code sessions does not establish
an application evaluation budget. Until those prerequisites and the isolated-service setup are
confirmed, the procedure below is historical and the current-model demonstration is NOT RUN.

The run `audit-two-model-demo-02` used the API, Postgres, BullMQ/Redis, worker, DeepSeek V4.1 Flash, Beam reviewer and Docker checks. It produced `return a + b` in a seeded isolated workspace. The run record said `succeeded` and four applied effects were present. A separately authored seven-case check passed in a network-disabled read-only container after the run. Evidence is in [`evidence/demo-2026-10-30`](evidence/demo-2026-10-30/). This is **one small run**, not evidence of general reliability or comprehensive isolation.

The earlier `audit-free-demo-01` used Beam for both roles and failed at `code` because the reviewer family equalled the coder family. Its real planner invocation and failure are preserved. We did not change the independence gate to make that run pass.

On 2026-11-01, the updated `model_call` configuration was rehearsed at commit `98000b5` in the separate local clone. Run `audit-policy-model-20261101-bb7b1961` succeeded with real DeepSeek and Beam calls and a separate post-run check; the evidence and its limits are in [`evidence/demo-2026-11-01`](evidence/demo-2026-11-01/). The clone used cached dependencies and manually seeded files; the full procedure below was not verified as a fresh GitHub installation.

The same controlled task was repeated successfully at code commit `883a14a` after the replay and policy changes. Run `audit-current-tree-20261101-7203d951` recorded three real model-usage events, four applied stage effects and a valid event chain; its separate seven-case test passed. The exact script, outputs and limitations are in [`evidence/demo-2026-11-01-current`](evidence/demo-2026-11-01-current/). It still used a local clone, cached dependencies, a reused isolated database and a manually seeded workspace.

The earlier model-backed run predates the pending-dispatch changes. On the current implementation, API 202 means the request is recorded for dispatch; the worker's dispatcher must be running to enqueue it. A later no-model API/worker smoke and an isolated Redis-unavailable recovery test passed. A clean local clone installed from the existing cache, built, and passed the no-model smoke. Two real-provider attempts ended unresolved: one advertised free model was unavailable, and the other exposed a nullable usage parsing defect. After its fix and a local fast-forward/rebuild, that model completed planning but rejected JSON output mode. DeepSeek V4.1 Flash and Beam then completed the same controlled addition task, including the independent post-run check; see `evidence/demo-2026-10-31/` and FA-023. The clone was local, not a GitHub checkout, and the workspace still required manual seeding.

In the successful run, the coder and reviewer were declared as `deepseek` and `reflection`, matching the provider's model identities. This is configuration-based independence, not cryptographic proof of which upstream weights actually served either response. The same workspace test.mjs was configured for both the built-in check and acceptance; those two checks are not independent. The post-run separate test was mounted read-only from outside the model workspace. The workspace test hash matched the untouched fixture `FB03A7C0B15E02CBCC8722560E87B19B1BBB90F86BF8000C4C16E96C960AD9AE`.

Provider events recorded two DeepSeek calls (1,139 input and 890 output tokens combined), one Beam review call (581 input and 351 output), and an estimated $0.0014097 for DeepSeek at configured conservative peak rates. This is gateway estimation, not a provider bill. The provider advertised Beam as free and DeepSeek as priced; prices and availability may change. The cap was $0.05 per route and 2,048 output tokens per call, not a guaranteed provider billing limit or aggregate across routes.

## Reproduction outline (Windows PowerShell)

The following captures the observed procedure. A local-clone rehearsal used the same fixture with an offline cached installation and a $0.02 estimated cap per route; it did not validate an uncached download or a GitHub clone. Use only isolated disposable services. Do not point these commands at production data. Set `$keyFile` to your local key file; never commit or print its contents. Docker image pulls may need network access. The repository requires Node `^22.22.2 || >=24.15.0` and pnpm 12.6.0.

1. From the repository root, install with `corepack pnpm install --frozen-lockfile` and build with `corepack pnpm exec turbo run build --filter=@buildasaas/api --filter=@buildasaas/worker --concurrency=2`.
2. Start disposable services on unused loopback ports. For example, create PostgreSQL `pgvector/pgvector:pg16` with user `audit`, password `audit-only`, database `audit`, published as `127.0.0.1:55432:5432`; create `redis:7` on `127.0.0.1:56379:6379`. Use distinct container names and `--rm`; verify ports and container names before starting. No volumes from another project are needed.
3. Choose a new run ID, compute the workspace segment with `node --input-type=module -e "import {runWorkspaceSegment} from './apps/worker/dist/agent-path.js'; console.log(runWorkspaceSegment('YOUR-RUN-ID'))"`, and create `<audit-root>/runs/<segment>/workspace/src`. From the evidence directory, copy `baseline-add.mjs.txt` there as `src/add.mjs` and `workspace-test.mjs.txt` as test.mjs. This manual seed is necessary in the current worker; it is not a repository-cloning feature.
4. Configure the process environment: `DATABASE_URL=postgres://audit:audit-only@127.0.0.1:55432/audit`, `REDIS_URL=redis://127.0.0.1:56379`, a fresh `API_TOKEN` of at least 24 characters, `API_PORT=18787`, `WORKER_HANDLERS=./scripts/smoke-handlers.mjs`, `POLICY_ALLOWED_ACTIONS=read,write,sandbox_exec,model_call,egress`, `AGENT_PATH_ROOT=<audit-root>`, `AGENT_PATH_IMAGE=node:20-bookworm-slim`, `AGENT_PATH_CHECKS=[{"name":"unit","command":["node","test.mjs"]}]`, and `AGENT_PATH_ACCEPTANCE=[{"name":"acceptance","command":["node","test.mjs"]}]`. The code handler declares `egress` among its internal actions even for this task; without it the stage is denied before it runs. This action grant is broad and must only be used in the controlled demonstration. Leave `AGENT_PATH_EGRESS` and `SANDBOX_EGRESS_*` unset so the sandbox is not granted a network. The handler module is required even when the built-in agent path is registered.
5. Set `MODEL_API_KEY` from the key file, `MODEL_BASE_URL=https://api.commandcode.ai/provider`, `MODEL_NAME=deepseek/deepseek-v4.1-flash`, `MODEL_PRICE_IN=0.30`, `MODEL_PRICE_OUT=1.20`, `REVIEW_MODEL_API_KEY` to the same key, `REVIEW_MODEL_BASE_URL` to the same base, `REVIEW_MODEL_NAME=reflection/beam:free`, `MODEL_COST_CAP_USD=0.05`, `MODEL_REQUEST_TIMEOUT_MS=60000`, `AGENT_PATH_CODER_FAMILY=deepseek`, `AGENT_PATH_REVIEWER_FAMILY=reflection`, `AGENT_PATH_REASONING_EFFORT=provider`, `AGENT_PATH_EDIT_FORMAT=whole`, `AGENT_PATH_MAX_STEPS=0`, `AGENT_PATH_MAX_REVISIONS=1`, and `AGENT_PATH_MAX_TOKENS=2048`. Check the provider's current prices and available models first. The two models are external services and receive the task and workspace context.
6. Run `node scripts/serve.mjs` in the configured environment. POST `/api/runs` with the chosen run ID, kind `build`, and stages `plan/read`, `code/write`, `test/sandbox_exec`, `review/read`. Each stage must carry `params.spec`: `Implement the existing add(a,b) export in src/add.mjs to return the arithmetic sum of two finite JavaScript numbers, including negatives and decimals. Preserve the tests in test.mjs.` Use the operator's bearer token. Read `/api/runs/<id>` and `/api/runs/<id>/events` until terminal; save the response and events. A terminal failure is evidence too.
7. Compare test.mjs against the original fixture. Mount the workspace read-only at `/workspace` and the preserved `independent-add-check.mjs.txt` file read-only at `/audit-check.mjs` into `node:20-bookworm-slim`; run `node /audit-check.mjs` with `--network none --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 64 --memory 128m --cpus 0.5`. Inspect the generated patch and run record.
8. Stop only the API/worker started for this demonstration and the two specifically named disposable containers. Keep the saved evidence. Do not run `docker compose down -v` against an existing project.

Failures to investigate include provider rate limits or authentication, absent local images, unsupported Docker binds, invalid environment values, missing handler registration, policy denial, failed checks, and non-independent reviewer configuration. See `PROGRESS.md` and `03-DEFECT-REGISTER.md` for unresolved risks, especially incomplete recovery of abandoned work.

## Stuck canceled run: operator recovery

In experimental strict mode, a cancellation racing a non-final successful attempt can leave a run
`running` after a later delivery is refused (FA-132). The operator-scoped API exposes
`GET /api/recovery/stalled?runId=<run-id>` to inspect unfinished runs and stalled claims. Its `runId`
filter applies to claims; the run list is not filtered by that parameter. Inspect all relevant queue
jobs, worker processes, subprocesses and external effects. A queue failure or an old timestamp alone
does not prove that work has stopped.

Only after independently establishing that all work has stopped, an authorized operator can submit
`POST /api/runs/<run-id>/resolution` with JSON fields `status: "unresolved"`, a nonempty `reason`, and
`evidence: { "workStopped": true, "reference": "<actual evidence reference>" }`. Use the configured
operator bearer token. Do not copy an attestation without evidence. The store writes a recovery event
with the verdict and reports the count of unfinished effect claims; it does not delete, replay or
resolve those claims. A later claim decision needs its own investigation. Project-scoped access does
not grant this global recovery route. In a PostgreSQL fixture the underlying transaction resolved the
specific reproduced stuck state and retained an unfinished claim; this exact HTTP flow and real worker
termination were not tested for this scenario. Automatic recovery and worker fencing remain open.
