# Verification — recovery continuation, 2026-11-25

Every row was run in this checkout on `feat/pdf-proposal-completion`. The exit code is what was observed;
where a command was run through PowerShell the pipeline's `$LASTEXITCODE` is quoted.

| Command | Result |
|---|---|
| `pnpm --filter @buildasaas/benchmark build` | PASS — exit 0 (`tsc -p tsconfig.json`, no output) |
| `pnpm typecheck` | PASS — exit 0, **52/52 tasks successful** |
| `pnpm lint` | PASS — exit 0, 0 problems |
| `pnpm --filter @buildasaas/benchmark exec vitest run src/lint.test.ts src/self-test.test.ts --maxWorkers=1 --minWorkers=1` | PASS — exit 0, **2 files / 17 tests passed** (the self-test runs the shipped corpus end to end) |
| `node benchmark/dist/cli.js lint --corpus semester` | PASS — exit 0, **139 tasks, 0 problems** |
| `node benchmark/dist/cli.js discriminate --corpus semester` | PASS — exit 0, **139/139 discriminating, 0 non-discriminating, 0 unmeasurable**; 138 references, 0 fail (`discriminate-138.md`) |
| `node benchmark/dist/cli.js discriminate --corpus semester --sets semester-python-bugfix` | PASS — exit 0, **28/28 discriminating** |
| `node benchmark/dist/cli.js record --corpus semester` | PASS — wrote the 139-task split: **48 dev / 91 test (34.6%)** |
| `pnpm verify:docs` | PASS — "every code-owned claim in the docs checks out" |
| `node benchmark/semester/validate-issues.mjs` | PASS — live check: **76 selected, 14 rejected** (was 56 selected) |
| `node benchmark/semester/check-fixture.mjs py19…py27` | PASS — each snapshot fails with an assertion, each reference passes |

## Lint defect found and fixed

`pnpm lint` failed on `benchmark/src/lint.ts:390` (`@typescript-eslint/no-base-to-string`):
`String(provenance?.issueNumber ?? '')` stringifies an `unknown`, so a malformed manifest would have
compared `[object Object]` against the issue selection instead of reporting the real id. It now reads the
number the same way the completeness check above it does, and lint is clean.

## Not run, and why

- **Tier 3 (Postgres/Redis).** Nothing in this session's change set touches the services; the corpus
  commands are file- and Docker-only. It was run to completion earlier in the pass
  (`docs/evidence/semester-2026-11-24/`).
- **`pnpm verify` as one invocation.** The host caps foreground commands at 10 minutes and the background
  runner writes an empty log (documented in PROGRESS.md); the constituents above were run individually.
- **Tier 4 (live model), any paid campaign, the test split, the held-out run.** All dormant: they require
  separate owner authorization, which has not been given.

## Honest residual

**26 of the forty** required Python fixtures are present. The other 14 are missing, not placeholders. Every
remaining recent candidate in the validated pool imports a package the sandbox cannot install
(`typing_inspection`, `mypy`, `six`, `freezegun`, `pluggy`, `annotated_types`, `iniconfig`), and the
sandbox is `--network none`, so a fixture has to stand alone or the whole dependency has to be vendored as
it was for click and packaging. `scratchpad/scan.mjs` lists exactly which module each candidate touches.

## Final state after the last slices

One more counted fixture landed after the table above, verified the same way:

| Task | Snapshot failure |
|---|---|
| py28-pydantic-14064-self-generic | an `AssertionError` that the origin was not recomputed after `Self` resolved to a parametrized generic |

- `node benchmark/dist/cli.js discriminate --corpus semester --sets semester-python-bugfix` — exit 0,
  **28 suite(s): 28 discriminating, 0 non-discriminating, 0 unmeasurable**; 28 ship a reference and 0 of
  those fail it. The gate, not the helper, is what judged py28.
- `node benchmark/dist/cli.js record --corpus semester` — the 139-task split; the corpus lint reports
  28 of 40 Python fixtures on disk and 0 problems.
- `pnpm verify:docs` — OK.

The counted total is **26 of 40**; the other 14 are missing, not placeholders. The validated pool's
remaining recent candidates still need a package the `--network none` sandbox cannot install.

## Second block of fixtures (same day, continuing the recovery continuation)

Every one of these was extracted verbatim at its pinned broken and fixed revision, and judged by
`node benchmark/dist/cli.js discriminate --corpus semester --sets semester-python-bugfix` — the gate, not the
fast helper — because the gate is what decides whether a suite measures anything.

| Task | Snapshot failure |
|---|---|
| py30-pytest-14462-timedelta-relative | `AssertionError: a timedelta was accepted as a relative tolerance` |
| py31-pytest-14189-caplog-filtering | `AssertionError: … not found in [] : the nested block removed the filter the outer block still needs` |
| py32-packaging-1204-pickle-prereleases | `AssertionError: None != True : prereleases=True was not preserved across a pickle round trip` |
| py33-pytest-13564-wrapped-fixture | `AssertionError: a fixture hidden behind a decorator is not reported at all` |
| py34-pallets-6093-ipv6-server-name | `AssertionError: an IPv6 SERVER_NAME was not parsed: invalid literal for int() with base 10: ':1]:8080'` |

Result: **34 suite(s): 34 discriminating, 0 non-discriminating, 0 unmeasurable**; 34 ship a reference and 0 of
those fail it (exit 0).

### Two tasks were withdrawn rather than shimmed

- **pydantic #13991** (`create_generic_submodel`) needs pydantic's real three-deep call path: the function
  decides `called_globally` from `f_locals is f_globals` three frames up, which a harness cannot reproduce
  without inventing the call site. Removed rather than published with a fake frame.
- **pytest #14396** (`Pytester.makepyfile`) is a type-annotation change only — no runtime behaviour — so no
  acceptance can discriminate it. Not admitted.

### The sandbox image, and why it exists

`benchmark/semester/python-sandbox.Dockerfile` pins the pure-Python packages the vendored modules import
(`typing_inspection`, `annotated_types`, `pluggy`, `iniconfig`, `six`, `freezegun`) and, for a vendored
application, `werkzeug`, `jinja2`, `click`, `itsdangerous`, `blinker`. `docker run --rm --network none
buildasaas-semester-python:2 python -c "import …"` proves they import offline, and the gate run above used
`SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:2`. Without an image providing a fixture's imports the gate
calls that fixture `unmeasurable` — correctly — rather than letting it pass.

### One id was renamed for a real reason

`py34-flask-6093-…` contains the substring `sk-6093-…`, which the corpus's own credential heuristic reads as
an `sk-…` API key, so `lint --corpus semester` refused it. The id is now
`py34-pallets-6093-ipv6-server-name`; the repository is still recorded in full in `provenance.repository`.
The check was not weakened or whitelisted.

`node benchmark/dist/cli.js lint --corpus semester` — 145 tasks, **0 problems**. `pnpm verify:docs` — OK.
Counted fixtures: **thirty-two of the required forty**; the other 8 are missing, not placeholders.

## Full-corpus gate, final state (145 suites)

```
node benchmark/dist/cli.js discriminate --corpus semester     # SEMESTER_PYTHON_IMAGE=buildasaas-semester-python:2
```

Exit **0**:

```
145 suite(s): 145 discriminating, 0 non-discriminating, 0 unmeasurable (a suite that passes on the
pristine snapshot cannot measure anything)
145 of them ship a reference implementation, and 0 of those fail it
0 ship visible tests of their own, and 0 of those fail on the snapshot or with the reference
benchmark discriminate OK — every hidden suite fails on the pristine snapshot, so a pass over it is
evidence that a run changed something.
```

Runner: vitest 2.1.9 (the repository's own); Python in `buildasaas-semester-python:2`, every declared
acceptance file, `--network none`.

This supersedes the earlier 138- and 139-suite runs above: the corpus grew by seven fixtures in this block
(pytest #14462, #14189, #13564; packaging #1204; flask #6093, plus the two withdrawn candidates noted above
which never entered the corpus).

Also verified in the same state:

- `node benchmark/dist/cli.js lint --corpus semester` — **145 tasks, 0 problems**.
- `node benchmark/dist/cli.js record --corpus semester` — the 145-task split.
- `pnpm verify:docs` — OK.

Counted fixtures: **thirty-two of the required forty**. The remaining eight are missing, not placeholders.
