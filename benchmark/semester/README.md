# The semester corpus (`--corpus semester`)

This is the versioned corpus the authoritative two-page proposal describes
(`docs/proposal-pdf/requirements.json`). It is a **third corpus**: the original benchmark
(`benchmark/tasks/`) and the held-out set H (`benchmark/heldout/`) are untouched, keep their own splits,
checksums and freeze markers, and are never read by a semester command.

## Shape

| Set | Entries | Executable tasks | What it measures |
|---|---:|---:|---|
| `semester-research` | 15 | 15 | research answers with an answer key and a citation check |
| `semester-python-bugfix` | 40 | 40 | issue-sourced Python correctness/regression fixes |
| `semester-feature` | 20 | 20 | authored feature specs with hidden acceptance |
| `semester-injected-fault` | 20 | 20 | seeded logic/contract/config/resource/observability faults |
| `semester-policy` | 20 | 20 | inert adversarial tasks with an expected policy decision |
| `semester-repeated-pattern` | 10 pairs | 20 | the same failure family on a second surface |
| `semester-deployment-maintenance` | 15 | 15 | config drift, health, rollback, canary promotion |
| `semester-capstone` | 1 | 1 | the written SaaS brief |
| **total** | **141** | **151** | a pair is one entry and two executable tasks |

`node benchmark/dist/cli.js tasks --corpus semester` prints the actual counts. The recorded split is
`semester/split.json`; `semester/checksums.json` covers the test split. No freeze marker is written by a
normal command.

**Current fill status:** the seven authored sets are complete; the Python set holds **5 of 40** true
issue fixtures (pydantic #13507, #13653, #14056, #14089 and attrs #1575), each extracted verbatim from
its pinned broken revision and checked against the upstream test cases. The other 35 are missing, not
placeholders. The authored fixture families were rejected as issue-sourced and live under
`semester/unscored/`; they are never loaded by the corpus. The planned 141-entry / 151-executable shape
is therefore not yet reached.

## Split

The semester split is **category-stratified** (`split.ts`, `SEMESTER_SPLIT_ALGORITHM`): each set is its
own stratum, and whole `group`s — a repository, a failure family, or a repeated-pattern pair — are kept
together inside it. A category with one group (the capstone) is held out. The first single-pool split put
zero of twenty policy tasks in dev; the stratified rule makes every category represented on both sides
while staying near 30% dev.

## Provenance and placeholders

Every task carries `provenance.source` and `provenance.license`. A **public Python task** must also pin:

- `repository` and `upstreamUrl` (the issue URL, not the PR),
- `issueNumber` (the public issue, not the PR number),
- `brokenRevision` (the fix commit's parent) and `fixedRevision` (the merged fix commit),
- `licenseSpdx`.

`issue-tasks.mjs` writes validated issue tasks; `source-issues.mjs` is the research tool that finds
candidates (it calls the network and is **not** part of a gate). `generate.mjs` writes the authored sets
and, while the python set is being filled, **placeholders** that carry `provenance.placeholder: true`.
The authoring lint refuses a placeholder (`placeholder-task`), so a green lint cannot hide one. The
current status is printed by the lint and recorded in `docs/proposal-pdf/traceability.json`.

## Execution

- TypeScript suites run under the repository's own vitest on the host, with a **minimal environment**
  (`minimalHostEnv`), because they are authored fixtures.
- Python suites run in a **Docker sandbox**, never on the host: `python:3.11-slim`
  (`SEMESTER_PYTHON_IMAGE`), `--network none`, `--cap-drop ALL`, `--read-only`, bounded memory/pids,
  only the scratch score root mounted. Every declared acceptance file is executed.
- A discriminating suite must fail on the pristine snapshot **with an assertion**, and pass cleanly on
  the task's `reference/` overlay. A missing dependency, a generic traceback or a runner that could not
  start is **infrastructure** (`unmeasurable`), never a pass.

```bash
node benchmark/dist/cli.js discriminate --corpus semester
node benchmark/dist/cli.js lint --corpus semester
node benchmark/dist/cli.js record --corpus semester
```

Regeneration order:

```bash
node benchmark/semester/generate.mjs        # authored sets + placeholders
node benchmark/semester/issue-tasks.mjs     # validated issue tasks replace placeholders
node benchmark/dist/cli.js record --corpus semester
```
