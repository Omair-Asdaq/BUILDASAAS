# University demo guide — BUILDASAAS semester loop

A concise, presentation-repeatable walkthrough of what is real in this worktree. Every command below
was run here; the expected outputs are the observed ones. The demo stays offline and local: no paid model
campaign, no test split, no held-out run.

## Prerequisites

- Node 22/24, pnpm 9+, Docker (engine running).
- The pinned Python sandbox: `docker build -f benchmark/semester/python-sandbox.Dockerfile -t buildasaas-semester-python:3.12 --build-arg PYTHON_VERSION=3.12 .`
  (the PEP 695 fixtures need 3.12; the image also pins the pure-Python dependencies).
- `docker pull node:22-alpine` — used by the capstone image builds.
- An installed workspace: `pnpm install --frozen-lockfile && pnpm build`.
- No credentials are needed for anything below. No network model call is made; the live capstone gate
  refuses without the owner's `LIVE_*` caps and `--confirm-live`.

## 1. The corpus (2 min)

```bash
node benchmark/dist/cli.js tasks --corpus semester | tail -5
node benchmark/dist/cli.js lint --corpus semester | tail -4
```

Say: the semester corpus is a **third** corpus with its own split and checksums; the historical
benchmark and the held-out set are untouched. It is complete at **141 entries / 151 executable tasks**:
the Python set is 40/40 recent issue fixtures. The split is 52 dev / 99 test (34.4%), with whole
repository/failure groups and repeated-pattern pairs kept together. The lint is clean.

## 2. All 151 hidden suites discriminate offline (4 min)

```bash
set SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:3.12
node benchmark/dist/cli.js discriminate --corpus semester
```

Expected: **151/151 discriminating, 0 non-discriminating, 0 unmeasurable**, 151 references clean. Each
suite fails with an `AssertionError` on the pinned broken revision and passes with the fixed
`reference/`. For the Python set alone:
`discriminate --corpus semester --sets semester-python-bugfix` reports 40/40. On the 3.11 image the two
PEP 695 fixtures are `unmeasurable` — never a pass.

Show one manifest:

```bash
cat benchmark/semester/tasks/semester-python-bugfix/py04-pydantic-14089-copy-defer-build-mock/manifest.json
```

Point at `issueNumber`, `brokenRevision`, `fixedRevision`, `licenseSpdx`: the provenance is a real public
issue and verified revisions, not a HEAD pin.

## 3. The normal scorer uses the same Python sandbox (3 min)

```bash
SEMESTER_PYTHON_DOCKER=1 pnpm --filter @buildasaas/benchmark exec vitest run \
  src/live-executor.test.ts --maxWorkers=1 --minWorkers=1 -t "measures a Python issue fixture"
```

Expected: PASS. The normal `createLiveExecutor().score` dispatches the `.py` suite to
`python:3.11-slim` as `python /workspace/acceptance/…`, in a Docker sandbox with no network. The broken
snapshot scores `passed:false` (RecursionError caught as an assertion failure); the same workspace with
the fixed `reference/` scores `passed:true`.

Say: the offline gate and the live scorer agree, and the hidden acceptance is evaluator-only.

## 4. The production capstone on real Compose (5 min)

```bash
node benchmark/dist/cli.js capstone-live --confirm-docker --mode offline \
  --out docs/evidence/semester-2026-11-25/capstone-live-offline
```

Expected: `capstone OK` and `phase: completed`. Watch the timeline: a model-authored build (labelled
`mock` offline), an independent review, a desired deploy through `DeploymentService` and the production
Compose provider (real image digest and healthcheck), a benign port-9000 mismatch observed **inside the
running container**, a model repair, an independent repair review, a durable approval, a verified
redeploy at a new loopback port, and a lesson written to `knowledge.json` and retrieved. The state is in
`state.json`; the approval is in `approvals.json`.

To show the approval gate without fabricating a decision:

```bash
node benchmark/dist/cli.js capstone-live --confirm-docker --mode offline --leave-pending --out <dir>
node benchmark/dist/cli.js capstone-resume --workdir <dir>/runs/<run>
```

Expected: `phase: awaiting-approval`, then `the approval is still pending; a human decision is required`,
and no redeploy. A human decides with
`capstone-decide --workdir <dir>/runs/<run> --actor owner@local --outcome approved --rationale "..."`.
Live mode (`--mode live`) refuses without `LIVE_MODEL=1`, the `LIVE_*` caps and `--confirm-live`; it was
run separately (three attempts, $0.006949) and is preserved in `docs/evidence/semester-2026-11-25/`,
raising the persisted approval. The owner approved the redeployment on 2026-11-26 (`owner@local`,
`decidedBy: human`); the recorded state is the completed resume. The demo command above stays offline and
costs nothing.

## 4b. The fixture preflight (historical, 4 min)

```bash
node benchmark/dist/cli.js capstone-preflight --confirm-docker
```

Expected: `preflight OK`. Watch the timeline:

- `real` — the Compose service, its in-container config, the loopback port and `/health`;
- `fixture` — the deterministic repair and the independent fixture reviewer;
- `pending` — the **real** owner approval, which stays pending in `state.json`.

The service is published on `127.0.0.1` only; the running binding is read back from the container. The
preflight injects a benign port-9000 mismatch, diagnoses it from the in-container config and running
port, repairs, redeploys, verifies and stores a retrievable lesson. The recorded digest is the base
image because the app is bind mounted; this is not the model-assisted capstone and not the production
Compose provider.

If Docker is not running, say **NOT VERIFIED** and show
`docs/evidence/semester-2026-11-25/capstone-preflight-success.json` plus the two preserved failed runs.

## 5. Adaptation: offline preflight cannot finalise (2 min)

```bash
node benchmark/dist/cli.js adapt --corpus semester --traces <dev-results.json> --confirm-freeze
```

Use any dev trace file for the demo; without `--evidence`, the command exits 1 with
`mode: offline-preflight` and refuses to write a freeze. This is the guard the report describes.

With recorded evidence (the repository's fixture or a real approved dev run):

```bash
node benchmark/dist/cli.js adapt --corpus semester --traces <dev-results.json> \
  --evidence <evidence.json> --confirm-freeze --cap-usd 1
node benchmark/dist/cli.js adapt-preflight --corpus semester --freeze <out>/freeze.json
```

Expected: final freeze written (`source: recorded-dev-evidence`); preflight says ready to freeze true,
ready for test false (dormant). The freeze binds the full checksum manifest and split.

## 6. The test gate refuses (1 min)

```bash
node benchmark/dist/cli.js run --corpus semester --split test --executor synthetic
```

Expected: refused — no adaptation freeze. With the final freeze but a wrong owner hash: refused. With
the right hash it then refuses at the missing corpus freeze marker. **Nothing executes.** The final
evaluation stays dormant until a separately recorded owner authorization.

## 7. The cost and throughput estimate (1 min, offline)

```bash
pnpm verify:cost
```

Expected: `cost and throughput estimate (7 arms, 11 routes): OK`, re-derived from evidence on disk. It
re-derives each arm's route count from the compiled configuration code and refuses if the campaign model
disagrees. It prints three different quantities, which the demo should keep distinct:

- **actual** — dev A/B/C-revised $0.408241 over 36 runs (the four ablations were never run); the live
  capstone $0.0069485 over three attempts (ledger `benchmark/.out/live-pass.json`); held-out **none**;
- **projected** — an estimate: the 52-task dev campaign ≈ $4.288111 (one repeat) / $12.864333 (three),
  the 99-task held-out campaign at three repeats ≈ $24.491710, one capstone ≈ $0.002627;
- **ceiling** — the enforced worst case `tasks × repeats × routes × $0.50` **summed over all seven arms**:
  dev $286.00 (one repeat) / $858.00 (three), held-out $1633.50, capstone $1.00. The capstone fits the
  recorded $2.00 pass cap; the seven-arm campaigns do not, so a campaign needs a separately recorded
  larger budget before the gate would admit it.

Throughput, serial: dev ≈ 9.5 h (28.6 h at three repeats), held-out ≈ 54.5 h; the capstone reached the
human gate in 36.7 s (one attempt) and the measured full offline loop is 32.4 s.

## What to claim, and what not to

- **Claim:** the seven-stage system exists; the worker runs it; the policy gate and durable approvals are
  wired; the research step is policy-gated and audited; the no-research ablation is a run-builder
  decision; the adaptation workflow is allowlist-guarded and evidence-gated; the corpus is complete at
  151 tasks / 141 entries with 40 verbatim, recent, discriminating Python issue fixtures and a recorded
  52/99 (34.4%) grouped split; the normal scorer uses the same sandboxed Python path; the production
  capstone wiring (real image builder, Compose provider, DeploymentService, independent review, durable
  approval, recovery, lesson retrieval) passes on real Docker.
- **Claim (live capstone):** the live model build and repair were independently accepted; the owner
  approved `deploy web to staging` on 2026-11-26 (`owner@local`, `decidedBy: human`); the recorded resume
  completed the redeploy, health and lesson (`state.json`: `phase: completed`, `redeployed`,
  `healthyAfterRedeploy`, `lessonRetrieved`). The initial `latest.json` preserves the pending
  presentation state; no decision was fabricated.
- **Do not claim:** that the pending `latest.json` itself redeployed, a live benchmark campaign (never
  run), a held-out or semester-corpus result (never run), a production deployment (local Compose staging
  only), or that an offline scripted decision is a human decision.

## Troubleshooting

- `python:3.11-slim` missing → `docker pull python:3.11-slim`; without it Python suites are
  `unmeasurable`, never a pass.
- Docker unavailable → the capstone preflight reports NOT VERIFIED; show the preserved evidence.
- A test spawn failure on Windows (`0xC0000142`) → rerun; the suite serial mode is the fallback.
- `pnpm verify:docs` fails → a path or script claimed in `docs/` is wrong; the gate is the source of truth.
