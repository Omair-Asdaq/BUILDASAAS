# University demo guide — BUILDASAAS semester loop

A concise, presentation-repeatable walkthrough of what is real in this worktree. Every command below
was run here; the expected outputs are the observed ones. The demo stays offline and local: no paid model
campaign, no test split, no held-out run.

## Prerequisites

- Node 22/24, pnpm 9+, Docker (engine running).
- `docker pull python:3.11-slim` — used by the sandboxed Python suites.
- An installed workspace: `pnpm install --frozen-lockfile && pnpm build`.
- No credentials are needed for anything below. No network model call is made.

## 1. The corpus (2 min)

```bash
node benchmark/dist/cli.js tasks --corpus semester | tail -5
node benchmark/dist/cli.js lint --corpus semester | tail -4
```

Say: the semester corpus is a **third** corpus with its own split and checksums; the historical
benchmark and the held-out set are untouched. It is planned at 141 entries / 151 executable tasks; the
current corpus is 139 tasks / 129 entries because the Python set is 26 of 40 true issue fixtures. The lint
is clean; it names the shortfall rather than hiding it.

## 2. Python fixtures discriminate offline (2 min)

```bash
node benchmark/dist/cli.js discriminate --corpus semester --sets semester-python-bugfix
```

Expected: 5/5 discriminating, 0 broken, 0 unmeasurable, references clean. Each suite fails with an
`AssertionError` on the pinned broken revision and passes with the fixed `reference/`.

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

## 4. Capstone preflight on real Compose (4 min)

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

## What to claim, and what not to

- **Claim:** the seven-stage system exists; the worker runs it; the policy gate and durable approvals are
  wired; the research step is policy-gated and audited; the no-research ablation is a run-builder
  decision; the adaptation workflow is allowlist-guarded and evidence-gated; the corpus splits are
  recorded; five Python issue fixtures are true, verbatim and discriminating; the normal scorer uses the
  same sandboxed Python path; the deterministic Compose preflight passes on real Docker.
- **Do not claim:** a 151-task finished corpus (it is 139/129), a model-assisted capstone (not wired), a
  held-out result (never run), a full semester-corpus campaign (not run), a production deployment
  (local Compose only), or a real human approval of the capstone (the approval is pending).

## Troubleshooting

- `python:3.11-slim` missing → `docker pull python:3.11-slim`; without it Python suites are
  `unmeasurable`, never a pass.
- Docker unavailable → the capstone preflight reports NOT VERIFIED; show the preserved evidence.
- A test spawn failure on Windows (`0xC0000142`) → rerun; the suite serial mode is the fallback.
- `pnpm verify:docs` fails → a path or script claimed in `docs/` is wrong; the gate is the source of truth.
