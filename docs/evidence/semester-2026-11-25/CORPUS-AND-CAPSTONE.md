# Evidence — corpus completion and the production capstone (2026-11-25)

All commands below were run in this worktree on 2026-11-25. Exit codes are the observed ones. The raw
logs are beside this file.

## 0. The pinned Python sandbox was stale — a real defect found by running the gate

`docker run … buildasaas-semester-python:3 python …` failed on
`ModuleNotFoundError: No module named 'pygments'` for py38, and on missing `pluggy` for the default
`python:3.11-slim`. The committed Dockerfile already names `pygments==2.18.0`, so the *image* was older
than the file. Rebuilt both tags from the committed Dockerfile:

```
docker build -f benchmark/semester/python-sandbox.Dockerfile -t buildasaas-semester-python:3 .
docker build --build-arg PYTHON_VERSION=3.12 -f benchmark/semester/python-sandbox.Dockerfile -t buildasaas-semester-python:3.12 .
```

After the rebuild, `node benchmark/semester/check-fixture.mjs py38 --image buildasaas-semester-python:3`
reported pristine `AssertionError`, reference clean. The 3.11 image still reports the two PEP 695
fixtures `unmeasurable` (`SyntaxError`), which is why the full gate uses the 3.12 tag (the README says
so).

## 1. Four more true, recent Python fixtures (36 → 40)

`benchmark/semester/add-pytest-fixtures.mjs` writes four fixtures, each vendoring `src/_pytest`
verbatim at the verified broken revision and overlaying only the fixed file(s) in `reference/`:

| Fixture | Issue | Opened | Broken → fixed | Discrimination |
|---|---|---|---|---|
| `py39-pytest-14161-monkeypatch-undo-stale-entry` | pytest #14161 | 2026-02-03 | `fd90f701…` → `47ed628d…` | pristine `AttributeError` from `undo()`; reference clean |
| `py40-pytest-14036-exceptiongroup-tracebackhide` | pytest #14036 | 2025-12-08 | `d7f61905…` → `75e6815c…` | pristine prints hidden `f1/f2/f3/g1` frames; reference clean |
| `py41-pytest-14214-raises-match-verbose-diff` | pytest #14214 | 2026-02-19 | `28d9c65a…` → `543b11f2…` | pristine still says "Skipping 51 identical leading characters" under `-v`; reference clean |
| `py42-pytest-13784-capsys-tee-doubled-output` | pytest #13784 | 2025-10-03 | `58d454a6…` → `46ea2a3c…` | pristine writes `hellohello`; reference clean |

Each was checked with `node benchmark/semester/check-fixture.mjs <id> --image buildasaas-semester-python:3`
(pristine assertion failure, reference exit 0) and again by the full gate. Provenance is recorded in
`benchmark/semester/issue-provenance.json` (57 rows: 50 recent, 7 supplemental) and each selected row is
marked `regressionExecuted: true` in `issue-selected.json`; the seven old issues are in its
`supplemental` array, which the lint refuses for a scored task.

## 2. Corpus shape and split

```
node benchmark/dist/cli.js lint --corpus semester      # exit 0
```

```
benchmark lint — 151 task(s), 0 problem(s)
  semester-research        15 / 15
  semester-python-bugfix   40 / 40
  semester-feature         20 / 20
  semester-injected-fault  20 / 20
  semester-policy          20 / 20
  semester-repeated-pattern 20 / 20
  semester-deployment-maintenance 15 / 15
  semester-capstone         1 /  1
```

```
node benchmark/dist/cli.js record --corpus semester    # exit 0
```

`split.json`: **52 dev / 99 test (34.4%)**, category-stratified. A direct check over every manifest
found **0 of 89 groups** and **0 of 10 repeated-pattern pairs** split across dev/test, and
**151 tasks − 10 pairs = 141 entries**. `checksums.json` records test-split digest
`4b65121a138b01bfd92043003b27483eff85d3e8611b1e4040266f1b511a5f68`.

```
node benchmark/dist/cli.js check --corpus semester
split: OK — dev 52, test 99
checksums: OK — test split 4b65121a…
freeze: NOT FROZEN — no freeze marker at semester/FREEZE.json
a test-split run is REFUSED — no freeze marker
```

## 3. Full fixture discrimination

```
SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:3.12 node benchmark/dist/cli.js discriminate --corpus semester
```

Raw log: `discriminate-151.log`.

```
151 suite(s): 151 discriminating, 0 non-discriminating, 0 unmeasurable
151 of them ship a reference implementation, and 0 of those fail it
```

The Python set alone:

```
SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:3.12 node benchmark/dist/cli.js discriminate --corpus semester --sets semester-python-bugfix
40 suite(s): 40 discriminating, 0 non-discriminating, 0 unmeasurable
40 of them ship a reference implementation, and 0 of those fail it
```

## 4. The production capstone (real Compose, production deployment subsystem)

`benchmark/src/capstone-live.ts` wires the written-brief path to `DockerImageBuilder`,
`DockerComposeProvider`, `DeploymentService`, a file-backed deployment store and approval inbox, a
model reviewer from a distinct family, the `RepairAgent` seam (`ModelRepairAgent`) and
`buildRetrievalContext`.

```
node benchmark/dist/cli.js capstone-live --confirm-docker --mode offline \
  --out docs/evidence/semester-2026-11-25/capstone-live-offline      # exit 0
```

The first attempt in that output directory used `capUsd: 0` and was refused by the gateway's own budget
check before any model output or image; it is preserved (`runs/capstone-1795639450140-…`, `phase: blocked`)
rather than deleted. The successful run is `runs/capstone-1795639463183-…`.

The run directory keeps `state.json`, `approvals.json`, `deployments.json`, `knowledge.json`, the
compose file, the Dockerfile and the authored app. The `build-context/` staged copies are removed from
the committed evidence: they are reproducible intermediates, and their Windows path length exceeded the
checkout limit. The image digests they produced are in `state.json`. Key entries from the observed timeline:

- `build desired image` → a real image digest; `deploy desired` → `verified: identity=passed,
  health=passed`; `verify desired` → published `127.0.0.1:32768`, behavioural check passed.
- `deploy incident` → `unresolved` because `docker compose up --wait` returned unhealthy;
  `observe benign failure` → the running container is `unhealthy`; `diagnose` reads
  `{"port":9000,"message":"Invoice API ok"}` **from inside the container**.
- `model repair` → `{"port":8080,"message":"Invoice API ok"}` (labelled `mock` offline);
  `independent repair review` → accepted, family `offline-reviewer-family`.
- `raise durable approval` → pending `deploy web to staging`; the offline preflight consumes a
  **labelled** `scripted-offline-preflight` decision.
- `redeploy repaired` → `verified: identity=passed, health=passed`; `verify repaired redeploy` →
  published `127.0.0.1:32770`, healthy; `lesson` → written to `knowledge.json` and read back through
  the retrieval ranker.

```
CAPSTONE_DOCKER=1 pnpm --filter @buildasaas/benchmark exec vitest run src/capstone-live.integration.test.ts
2 passed (63 s)
```

The second real-Docker test stops at `awaiting-approval`, confirms a resume with no decision changes
nothing, writes a decision through `decideCapstone` (the human channel), and resumes: the repaired
release is redeployed, verified healthy and the lesson is retrieved. That is the durable resumable
approval proven with the production stack, not only with a fake.

**Pending approval, resumable, not fabricated:**

```
node benchmark/dist/cli.js capstone-live --confirm-docker --mode offline --leave-pending --out …
phase: awaiting-approval
approval: 280ca9c1-… (pending) outcome null

node benchmark/dist/cli.js capstone-resume --workdir …\runs\capstone-1795640085188-628c5786
phase: awaiting-approval
capstone NOT COMPLETE — the approval is still pending; a human decision is required
```

No redeploy happened and no decision was written. The human channel is
`capstone-decide --workdir <dir> --actor owner@local --outcome approved|denied --rationale <text>`
(the store enforces the `owner` role; a second decision is refused).

**The live gate is real:**

```
node benchmark/dist/cli.js capstone-live --confirm-docker --mode live …
capstone-live refused — --mode live needs LIVE_MODEL=1
```

No live model call and no paid campaign were made. No credentials were printed or written.

### 4c. The worker's own loop, against real Docker and PostgreSQL

An isolated Compose project (`-p buildasaas-pdf-evidence`, its own volume, removed with
`down -v --remove-orphans`) supplied PostgreSQL. Two existing worker integration suites were rerun:

```
DATABASE_URL=postgres://buildasaas:buildasaas@127.0.0.1:5432/buildasaas DEPLOYMENT_DOCKER=1 \
  pnpm --filter @buildasaas/worker exec vitest run src/capstone-loop.integration.test.ts   # 1 passed (26 s)
DATABASE_URL=… DEPLOYMENT_DOCKER=1 \
  pnpm --filter @buildasaas/worker exec vitest run src/release-acceptance.integration.test.ts  # 1 passed (24 s)
```

- `capstone-loop`: deploy a stable release by digest → verify identity+health → operate probes it →
  inject a broken release → the operate stage raises the alert → remediation asks a human, gets an
  approval, rolls back through `DeploymentService` → the stable digest is running again → portfolio
  records the decision. Real Docker, real PostgreSQL, one flow.
- `release-acceptance`: source → real `DockerImageBuilder` image → Compose staging → identity+health →
  an unhealthy incident → approval → a corrected source/build → reverify → redeploy → the repair is
  recorded as a project-scoped verified lesson. Real Docker, real PostgreSQL.

Together with `capstone-live`, this is the worker path and the production deployment subsystem actually
running, not a claim by compilation.

## 5. Adaptation and freeze

```
node benchmark/dist/cli.js adapt --corpus semester --traces benchmark/.out/adapt-traces.json \
  --confirm-freeze --out benchmark/.out/adapt-offline-151                       # exit 1 (refused)
mode: offline-preflight (labelled preflight; not a final freeze)

node benchmark/dist/cli.js adapt --corpus semester --traces benchmark/.out/adapt-traces.json \
  --evidence benchmark/.out/adapt-evidence.json --confirm-freeze --cap-usd 1 \
  --out benchmark/.out/adapt-final-151                                          # exit 0
mode: recorded-dev-evidence
freeze 0f5fa22f344db9878140738bd048cbc46e7bb8e1bb6fd2e7072f78ee7bcc9092

node benchmark/dist/cli.js adapt-preflight --corpus semester \
  --freeze benchmark/.out/adapt-final-151/freeze.json
ready to freeze: true
ready for test:  false (the test split is not run by this command)
```

The freeze binds the new 151-task manifest but the campaign still requires its own matching freeze,
the owner authorization equal to the hash, the corpus freeze marker and `--confirm-test`. A test run
with a wrong owner hash was refused and executed nothing. The rater protocol is pre-registered at
`docs/proposal-pdf/RATER-PROTOCOL.md`.

## 6. Verification this pass

| Command | Result |
|---|---|
| `pnpm typecheck` | PASS — 52/52 tasks |
| `pnpm lint` | PASS — exit 0 |
| `pnpm --filter @buildasaas/benchmark build` | PASS |
| benchmark suite, serial (excl. self-test) | PASS — **428 passed, 10 Docker-gated skipped** (`benchmark-test-serial-rest-2.log`) |
| benchmark self-test | PASS — 3/3 |
| `vitest run src/protocol.test.ts` | PASS — 9/9; every historical artifact hash still matches |
| `node benchmark/dist/cli.js check --corpus semester` | PASS — split/checksums OK; not frozen |
| `discriminate --corpus semester` (3.12) | PASS — **151/151**, references clean |
| `capstone-live --mode offline` | PASS — full production loop, real Docker |
| `CAPSTONE_DOCKER=1 vitest run src/capstone-live.integration.test.ts` | PASS — 2/2 (63 s): full loop and pending→human-decision→resume |
| worker `capstone-loop.integration.test.ts` (Docker + Postgres) | PASS — 1/1 (26 s) |
| worker `release-acceptance.integration.test.ts` (Docker + Postgres) | PASS — 1/1 (24 s) |
| `capstone-live --leave-pending` + `capstone-resume` | PASS — pending, unchanged, no decision invented |
| `adapt` (no evidence) / `adapt --evidence` / `adapt-preflight` | refused / final freeze / ready-to-freeze true, ready-for-test false |
| `pnpm verify:docs` | PASS |

## 7. Remaining blockers and gaps (with evidence)

1. **No live model capstone and no paid campaign.** `capstone-live --mode live` refuses without
   `LIVE_MODEL=1`, `LIVE_PASS_CAP_USD`, `LIVE_BUDGET_CAP_USD` and `--confirm-live`; no such
   authorization is recorded in this worktree. The same `ModelRepairAgent` and `ModelReviewer` classes
   are what the live path uses.
2. **The human approval is pending.** `capstone-live-pending/runs/…/approvals.json` holds one pending
   `deploy web to staging` approval. A human must run `capstone-decide` and then `capstone-resume`.
3. **No test-split or held-out run.** `check --corpus semester` reports no freeze marker and
   `run --split test` refuses; the adaptation preflight says ready for test false.
4. **The corpus gate needs the 3.12 image.** On 3.11 the two PEP 695 fixtures are `unmeasurable`
   (never a pass), which is documented rather than hidden.
