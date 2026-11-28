# Verifying — the tiers, and what each one actually proves

The project's rule is **evidence-or-it-didn't-happen**. A verification claim must name the command,
its exit code, and whether the suites **ran**. Two rules follow, and both are enforced by tooling
rather than by memory:

- **M18 — a skip is not a pass.** A gated suite that skips looks identical to a passing one in a
  normal summary. `pnpm verify:db` exists to make that impossible (see tier 3).
- **M17 — never trust a bare `pnpm --filter <pkg> test` for a workspace dependency.** It resolves the
  dependency from its built `dist`, so a stale build silently tests old code. Use `pnpm test:pkg`,
  which goes through Turbo and honours `dependsOn: ["^build"]`.

## Tiers

| Tier | Command | Proves | Requires |
|---|---|---|---|
| 0 | `pnpm --filter <pkg> typecheck && pnpm --filter <pkg> test` | the package compiles and its unit tests pass | nothing |
| 1 | `pnpm test:pkg <pkg>` | the same, with dependencies freshly built (M17) | nothing |
| 2 | `pnpm verify` | build + typecheck + lint + **all** offline tests + the docs claims | nothing |
| 3 | service-backed (below) | the DB-gated and Redis-gated suites **actually ran** | Docker (or a reachable Postgres/Redis) |
| 4 | live model smoke | the real provider path works end to end | the key in `.env` + network |
| 5 | CI | the same on a clean machine | a push |

Cheapest first. Stop at the tier the change needs — but never claim tier 3 from a tier-2 run.

## The headless stack (`pnpm stack`)

`pnpm stack` starts Postgres, Redis, the API and the worker in one process tree; `--dry-run` prints the
resolved environment and the commands without starting anything. With no subsystem configured it runs
the deterministic phase pipeline (`PHASE_PATH=1`, no model key). It is a manual/smoke entry point, **not**
a substitute for tier 3: a tier-3 claim still needs `pnpm verify:db` against the same services, and the
DB- and Redis-gated suites must actually run. The stack leaves the containers running on Ctrl+C unless
`--down` is passed; `docker compose down` is the manual equivalent.

## The docs gate (`pnpm verify:docs`)

Documentation is an unverified assertion unless something checks it, and before this gate the docs were
checked by nothing. Today it checks `docs/*.md` plus `README.md`; the gate checks only the
claims the **code owns** — paths, links, `pnpm` script
names, migration ids and the README indexes — and deliberately does not check rationale or intent,
because a gate that argues with prose gets disabled.

```
pnpm verify:docs                              # check the docs
node scripts/verify-docs.mjs --self-test      # prove the checker can fail, both directions
```

A proposal document may name files it argues for rather than files that exist; those are exempt from
path existence only (`EXEMPT_FROM_PATH_CLAIMS`), and the exemption is a named list, not a pattern. A
reference such as `scripts/verify-docs.mjs:48` is treated as a path, not as a line number — the suffix
is stripped before the file is looked up.

It runs inside `pnpm verify`, so it needs nothing extra.

## The benchmark harness self-test (`pnpm verify:benchmark`)

The benchmark harness has the same obligation as any other gate: a check nobody has seen fail is not
evidence. Its self-test (64 checks as of the pass ceiling: the 62 prior, plus the semester protocol's
C-revised→D mapping and its corpus, 2026-11-23) drives the harness's
safety properties with fixtures and exits non-zero on a broken one — split determinism, the refusals of
the test-split guard, the ablation switches changing behaviour and being logged, the metrics computing
to known values, the loader refusing a malformed task, the live executor's refusals (no `LIVE_MODEL`, no
confirmation, no reviewer route, no budget), the pass ceiling refusing a worst case that crosses
`LIVE_PASS_CAP_USD` with one ledger counting already-recorded spend, a live record never being reported
as "no model answered", and the authoring lint refusing a task with no hidden test.

```
pnpm verify:benchmark                          # build the harness and run its self-test
node benchmark/dist/cli.js self-test           # the same, directly
node benchmark/dist/cli.js lint                # the authoring checklist; exit 1 on any problem
node benchmark/dist/cli.js check               # the recorded split, checksums and freeze state
```

## The cost and throughput gate (`pnpm verify:cost`)

`benchmark/semester/cost-estimate.mjs` re-derives the recorded spend and projects the planned campaigns
from evidence on disk, spending nothing and running no split. It reads the three dev-arm summaries, the
live capstone states, the offline run and the pass ledger; a missing source or a ledger that disagrees
with the attempts exits 1. It models all **seven** configurations the proposal requires (A, B,
C-revised and the four mandatory ablations), re-derives each arm's route count from the compiled
configuration code (`benchmark/dist/campaign-arms.js`, itself checked by
`benchmark/src/campaign-arms.test.ts`) and refuses if the model disagrees, then writes
`docs/evidence/semester-2026-11-25/COST-AND-THROUGHPUT.json` and keeps three quantities apart:
**actual** (measured), **projected** (an estimate from the historical dev pilot) and **ceiling** (the
enforced `tasks × repeats × routes-per-run × per-route-cap` worst case, summed **additively** over the
seven arms). At the recorded $0.50 route cap and $2.00 pass cap, the capstone's $1.00 ceiling fits while
the seven-arm dev ($286.00) and held-out ($1633.50) ceilings do not — the number a campaign budget must
cover.

```
pnpm verify:cost                               # build the model, re-derive; writes COST-AND-THROUGHPUT.json
```

## The campaign preflight (`pnpm verify:campaign`)

`pnpm verify:campaign` runs three offline gates and spends nothing, calls no provider and never runs the
test split. Each is a gate that exits 1 on a mismatch, and each writes a machine-readable artifact under
`docs/evidence/semester-2026-11-25/`:

- `campaign-preflight.mjs` → `CAMPAIGN-PREFLIGHT.json`: proves the seven-arm campaign is accounted for
  (each arm's routes re-derived from `resolveProtocolArm` + `routesPerRun`), that 99 held-out tasks × 3
  repeats is the shape, that the ceiling is **additive** over the seven arms, and that the corpus freeze
  gate and the adaptation gate each **fail closed** (no confirmation, no marker, fewer than three
  repeats, no final freeze, a wrong owner hash, a stale corpus) and open only on the exact final freeze.
- `dev-campaign.mjs` → `DEV-CAMPAIGN.json`: the reproducible development-only adaptation campaign, as a
  recipe and a preflight. It reports a precise worst-case spend for both a full 52-task campaign and the
  12-task pilot, whether each fits the recorded cap, and the exact ceiling the owner must authorise. It
  never spends (`readyToRun: false`).
- `approval-packet.mjs` → `APPROVAL-PACKET.json`: the pending live capstone's approval packet — the run
  and approval identity, the repaired digest verified against the builder's `image.iid`, the loopback
  destination, the exact `capstone-decide`/`capstone-resume` commands and the additional cost ceiling
  (the resume deploys the already-built digest, so it calls no provider). It never decides or resumes.

```
pnpm verify:campaign                            # three offline campaign gates; writes their artifacts
```

## The live gate (`pnpm verify:live`)

`pnpm verify:live` answers two questions and spends nothing. First it reports the **live environment**:
one line per variable a live run reads, `set` or `absent` — never a value, not even the key's length,
because a preflight that prints a secret is worse than none — then the verdict from `loadLiveRun`
itself, as two lines rather than one: the gate, and the routes and budget with the gate forced on, so a
missing `LIVE_MODEL` cannot hide a missing `MODEL_NAME` behind it. Second it proves the **wiring**: a
deterministic fake model and a fake sandbox runner drive `createLiveExecutor` for A (the reduced path)
and C (the real agent path, plan → code → test → review, with an independent review), the hidden suite
is scored, and every request is counted against the injected transport — so a call that could reach a
network fails the gate.

It needs no Docker daemon and no network, which is the point of having it beside
`pnpm verify:benchmark`: `benchmark/acceptance/` proves the *image* (Docker-gated), and this proves the
wiring above it.

```
pnpm verify:live                               # the preflight and the fake-model end-to-end
node benchmark/dist/cli.js verify-live         # the same, directly
```

**The test split is never run by any of these.** Where a check concerns the test split it takes the
authorisation *decision* and nothing else. A test run needs a freeze marker and the owner's explicit
confirmation, neither of which exists in a default checkout — see
[EVALUATION-BENCHMARK.md](EVALUATION-BENCHMARK.md).

## A gated suite may not mutate another suite's data

Many suites run in parallel against **one** Postgres and Redis — turbo parallelises packages, and
vitest parallelises files within a package. Shared tables were therefore a source of false failures:
`TRUNCATE event_log` in one suite deleted rows another was asserting on, and a global `count(*)` raced
a sibling writing the same table. Three such defects were found and removed on 2026-10-05.

The rule: **a gated suite owns its data.** Use unique keys (a per-run id or hash) and scope every
assertion to the rows it created. Never `TRUNCATE` or `DELETE` a table another suite may depend on —
`event_log`, `stage_effect` and the `knowledge_*` tables are all shared. Prefer counting your own rows
over a global count.

## The four CI jobs, and how much of them is verified locally

| Job | Steps | Verified locally? |
|---|---|---|
| `verify` | `install --frozen-lockfile`, build, typecheck, lint, test, `verify:db`, the db self-test, `verify:docs`, the docs self-test, `verify:benchmark` — with Postgres and Redis as service containers | **Yes** — every step has been run here against the same images and credentials the workflow declares |
| `sandbox` | install, `pnpm test:pkg @buildasaas/sandbox` and `pnpm test:pkg @buildasaas/runtime` with `SANDBOX_DOCKER=1` | **Yes** — sandbox 36 passed (plus its deliberate gated-off marker), runtime 195 passed including the three Docker agent-path tests |
| `deployment` | install, `pnpm test:pkg @buildasaas/deployment` with `DEPLOYMENT_DOCKER=1` | **Yes** — 86 passed locally, including the three Compose tests that bring an image up and observe it by digest |
| `acceptance` | install, `pnpm --filter @buildasaas/benchmark acceptance:image`, then `pnpm test:pkg @buildasaas/benchmark` with `LIVE_ACCEPTANCE_DOCKER=1` | **Yes** — the image builds and the gated suite scores a real seed task with the real runner; the benchmark suite reports 375 passed, including the eight Docker acceptance tests. Without this job no tier would run that suite: `pnpm verify:db` walks only `packages/*` and `apps/*` |

`LIVE_ACCEPTANCE_DOCKER` is in `turbo.json`'s `globalEnv` for the same reason `DEPLOYMENT_DOCKER` is: a
cached test result must not be replayed as if the gate had run.

What remains unproven is the **runner**, not the commands: the GitHub-hosted environment, its Node 24
toolchain (a local machine is likely to be newer), the `services:` container provisioning, and the
`actions/*` steps themselves. The commands are verified; the machinery that executes them is not.

## Tier 0/1 — the inner loop

```bash
pnpm --filter @buildasaas/<pkg> typecheck && pnpm --filter @buildasaas/<pkg> test
# or, when the package consumes another workspace package:
pnpm test:pkg @buildasaas/<pkg>
```

Typecheck first, then test: writing a test against an interface you have not re-read is the cheapest
mistake to make and the fastest to catch. When a test uses another package's interface, add a
type-level assertion so an arity or shape change fails at typecheck, not at a call site:

```ts
import { assertType } from 'vitest';
assertType<RosterExecutor>(worker);
```

## Tier 2 — the whole repo, offline

```bash
pnpm verify
```

Expect `FULL TURBO` (all tasks replayed from cache) when nothing changed. If a task re-runs, Turbo's
declared `globalEnv` decided the inputs changed — see `turbo.json`.

## Tier 3 — service-backed (run and green since 2026-10-03)

Run each step as its own command with its own timeout. Booting the engine inside a verification
command truncates the run and leaves an opaque half-state (that has already happened twice).

```bash
# 1. engine (bounded; if it does not come up in ~4 minutes on a loaded machine, stop and see below)
docker version

# 2. services
docker compose up -d

# 3. wait until Postgres answers
docker compose exec -T postgres pg_isready -U buildasaas

# 4. the full pipeline, gated suites included
DATABASE_URL=postgres://buildasaas:buildasaas@localhost:5432/buildasaas \
REDIS_URL=redis://localhost:6379 \
pnpm verify

# 5. the proof: fail unless every gated suite really ran
DATABASE_URL=... REDIS_URL=... pnpm verify:db

# 6. cleanup — the machine is shared
docker compose down
```

`pnpm verify:db` builds each gated package through Turbo, runs its suite with the JSON reporter, and
**exits non-zero if any `*.integration.test.ts` reports zero passing tests** while the services are
configured. It prints one line per suite (`RAN` / `SKIP` / `GATED OFF`) so a report can quote what
actually executed. A skipped suite is a failure of this command, not a pass of the pipeline.

Coverage is **discovered, not declared**: the command walks `packages/*` and `apps/*` for gated suites
and runs every package that owns one, so a new suite is covered the moment it exists. A gated file on
disk that does not appear in the run is itself a failure ("present but not executed").

Suites whose gate is not the services **declare it** in the file:

```ts
// verify-db:requires SANDBOX_DOCKER=1
```

When that variable is unset the suite is reported as `GATED OFF  docker.integration.test.ts — needs
SANDBOX_DOCKER=1` and does not fail the run — a deliberate gate is named, never silently passed. When
the variable *is* set, the suite must run.

Current coverage (measured 2026-11-07, session 2): **27 gated suites executed** across 7 packages
(deployment, memory, pipeline, runtime, sandbox, workflow, worker), with **5 further suites named
GATED OFF** — `docker.integration.test.ts` and `agent-path-sandbox.integration.test.ts` (need
`SANDBOX_DOCKER=1`), `docker-compose.integration.test.ts` and `image-builder.integration.test.ts`
(need `DEPLOYMENT_DOCKER=1`), and `local-embedder.integration.test.ts` (needs `LOCAL_EMBEDDING=1`,
which downloads the pinned ONNX model). Each is run by its matching CI job or the semantic job. The
two Redis suites are `RAN`:
the runner sets `REDIS_INTEGRATION=1` for the child and
consults the same environment when classifying the report. (Before 2026-11-07 it classified against
its own `process.env`, so a suite that ran could still be printed as `GATED OFF`; the classification
now uses the child's environment.) The header counts the suites that *ran*, never the files
discovered — count the `RAN` and `GATED OFF` lines, not the headline number.

**Prove the gate can fail** — because a gate nobody has seen fail is not evidence:

```
node scripts/verify-db.mjs --self-test
```

It feeds a known-bad report (one skipped suite, one passing) through the same decision rule and exits
non-zero if the skip is *accepted*. CI runs it on every build. The end-to-end version is also recorded:
placing a deliberately skipped gated suite in the tree makes `pnpm verify:db` exit 1.

### If Docker will not start

Docker Desktop can fail to boot on a loaded machine — it has, twice, during this work. Then:

1. Retry when the machine is idle; do not fold the boot into a verification command.
2. Report the tier as **blocked**, naming the exact suites that did not run. Never report it as green.
3. Treat **CI as the authoritative gate** — `.github/workflows/ci.yml` provisions Postgres *and*
   Redis, so the gated suites run there on every push.

## Tier 4 — the live model smoke

```bash
LIVE_MODEL=1 pnpm --filter @buildasaas/model-gateway test
```

Reads `MODEL_API_KEY` / `MODEL_BASE_URL` / `MODEL_NAME` from the environment (`.env` is gitignored).
The key is never printed; do not paste it into a command, an issue or a log. The suite asserts a real
completion returns text and token counts, so it proves the guarded transport and provider adapter.

## Tier 5 — CI

`.github/workflows/ci.yml` runs `install → build → typecheck → lint → test` with Postgres and Redis
services, plus a separate `SANDBOX_DOCKER=1` job and a `DEPLOYMENT_DOCKER=1` job for the Docker-gated
suites, and a `LIVE_ACCEPTANCE_DOCKER=1` job that builds the acceptance image and runs the benchmark's own
Docker-gated suite — the one no other tier reaches. It is the only tier that runs on a clean machine, so a
local pass is not a substitute for it.

## What each variable gates

| Variable | Gates |
|---|---|
| `DATABASE_URL` | every `*.integration.test.ts` in `packages/memory` |
| `REDIS_URL` | `packages/workflow/src/redis.integration.test.ts` |
| `SANDBOX_DOCKER=1` | `packages/sandbox/src/docker.integration.test.ts` (pulls an image) and `packages/runtime/src/agent-path-sandbox.integration.test.ts` |
| `DEPLOYMENT_DOCKER=1` | `packages/deployment/src/docker-compose.integration.test.ts` (brings a Compose service up) |
| `LIVE_MODEL=1` | `packages/model-gateway/src/live.test.ts` |
| `LIVE_ACCEPTANCE_DOCKER=1` | `benchmark/src/acceptance-image.integration.test.ts` — scores a real seed task with the real acceptance image (build it first: `pnpm --filter @buildasaas/benchmark acceptance:image`; it is not discovered by `pnpm verify:db`, which walks only `packages/*` and `apps/*`). The `acceptance` CI job runs exactly this |
| `SEMESTER_PYTHON_DOCKER=1` | `benchmark/src/live-executor.test.ts` — the **normal scorer** runs a Python issue fixture in `python:3.11-slim`: the broken revision fails and the fixed `reference/` passes. The image must be present locally (`docker pull python:3.11-slim`); `LIVE_PYTHON_ACCEPTANCE_IMAGE` overrides it |
| `LIVE_PYTHON_ACCEPTANCE_IMAGE` | the image a Python hidden suite runs in for the live scorer; defaults to `python:3.11-slim`. The TypeScript acceptance image has no Python interpreter, so the scorer dispatches by acceptance-file extension (`/.py/` → this image; otherwise the configured acceptance command) |
| `MODEL_API_KEY` / `MODEL_BASE_URL` / `MODEL_NAME` | app gateway configuration (`apps/orchestrator/src/config.ts`) |
