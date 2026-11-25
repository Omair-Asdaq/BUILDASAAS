# Verification — recovery continuation, 2026-11-25

Every row was run in this checkout on `feat/pdf-proposal-completion`. The exit code is what was observed;
where a command was run through PowerShell the pipeline's `$LASTEXITCODE` is quoted.

| Command | Result |
|---|---|
| `pnpm --filter @buildasaas/benchmark build` | PASS — exit 0 (`tsc -p tsconfig.json`, no output) |
| `pnpm typecheck` | PASS — exit 0, **52/52 tasks successful** |
| `pnpm lint` | PASS — exit 0, 0 problems |
| `pnpm --filter @buildasaas/benchmark exec vitest run src/lint.test.ts src/self-test.test.ts --maxWorkers=1 --minWorkers=1` | PASS — exit 0, **2 files / 17 tests passed** (the self-test runs the shipped corpus end to end) |
| `node benchmark/dist/cli.js lint --corpus semester` | PASS — exit 0, **138 tasks, 0 problems** |
| `node benchmark/dist/cli.js discriminate --corpus semester` | PASS — exit 0, **138/138 discriminating, 0 non-discriminating, 0 unmeasurable**; 138 references, 0 fail (`discriminate-138.md`) |
| `node benchmark/dist/cli.js discriminate --corpus semester --sets semester-python-bugfix` | PASS — exit 0, **27/27 discriminating** |
| `node benchmark/dist/cli.js record --corpus semester` | PASS — wrote the 138-task split: **48 dev / 90 test (34.8%)** |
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

**25 of the forty** required Python fixtures are present. The other 15 are missing, not placeholders. Every
remaining recent candidate in the validated pool imports a package the sandbox cannot install
(`typing_inspection`, `mypy`, `six`, `freezegun`, `pluggy`, `annotated_types`, `iniconfig`), and the
sandbox is `--network none`, so a fixture has to stand alone or the whole dependency has to be vendored as
it was for click and packaging. `scratchpad/scan.mjs` lists exactly which module each candidate touches.
