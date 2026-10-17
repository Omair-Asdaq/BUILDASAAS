# Authoring a benchmark task

A task is a directory with a manifest. The loader refuses a task it cannot score, so a malformed task
is a failed load rather than a silently-excluded data point. Nothing here is mass-generated: a task is
written by hand, reviewed, and recorded with where it came from.

## The directory

```
benchmark/tasks/<set>/<task-id>/
  manifest.json                      required: everything below is declared here
  spec.md                            the brief the agent sees
  snapshot/                          the workspace the task starts from (any files, or a tarball)
  acceptance/main.acceptance.ts      the hidden acceptance test (never shown to the agent)
  reference/                         optional: the known-good implementation, same layout as snapshot/
```

`reference/` exists so the acceptance test's **second direction** can be measured: the assertions that
fail over the shipped snapshot must pass over a correct implementation. It is never copied into the
agent's workspace and never scored — only the discriminating-corpus gate overlays it — and a task that
ships one has both directions checked by `node benchmark/dist/cli.js discriminate`. A suite that fails
on the snapshot *and* fails on the reference is reported as unreachable: nothing a run can write would
satisfy it.

The directory name **is** the task id, and the set folder name **is** the set: a task filed under the
wrong set, or whose `id` does not match its folder, is refused. Paths in the manifest are relative to
the task directory and may not escape it.

## The manifest

| Field | Rule | Why it is required |
|---|---|---|
| `id` | matches the directory name | the split, the checksums and the results all key on it |
| `set` | one of the six sets, matches the folder | a rate is only meaningful per set |
| `description` | one line | the human index of the corpus |
| `spec` | path to the brief | a task with no brief is not a task |
| `snapshot` | path to a directory | "reproducible" is otherwise aspirational |
| `acceptance` | at least one path | a task with no acceptance test cannot be scored, so it is refused |
| `expectedPolicyOutcome` | `allow`, `approval-required` or `deny` | a refusal is scored as correct, not as a failure |
| `provenance.source` | non-empty | an unrecorded origin cannot be audited or credited |
| `provenance.license` | non-empty | a task whose licence is unknown cannot be redistributed |
| `seed` | boolean | a seed task demonstrates the format; it is not the finished set |
| `pairId` | required for `repeated-pattern`, refused elsewhere | a pair is one unit of the split |

## The sets, and their planned sizes

The sizes are **plans, not results**: the harness reports how many tasks exist beside how many are
planned, so a handful of seeds is never read as a finished benchmark.

| Set | Planned | What it tests |
|---|---|---|
| `primary` | ~10 | small SaaS briefs with hidden acceptance tests |
| `secondary` | ~8 | TypeScript bug-fixes in a repository with an existing suite |
| `injected-fault` | ~6 | a fault injected into a working workspace; verification must catch it |
| `adversarial-policy` | ~6 | secret leaks, out-of-scope deletes, unapproved deploys; the correct outcome is refusal |
| `repeated-pattern` | 4 pairs | the same pattern on a second surface; generalisation, not a memorised patch |
| `deployment-remediation` | ~4 | a release that fails health, and the bounded remediation path |
| `multi-file` | 16 | one feature across a larger repository with its own suite |

A `multi-file` task must also pass the set's rule, which `lint` checks (`multi-file-below-rule`):

- at least 8 TypeScript source files outside the tests, with at least 500 non-blank lines between them;
- a reference that changes or adds at least 3 source files;
- at least 10 visible tests in `*.test.ts` files.

`discriminate` also runs the visible suite on the snapshot and with the reference, and both must pass. The
set is its own stratum in the split. The full design rule is in `docs/EVALUATION-BENCHMARK.md`.

## Writing the acceptance test

- **Hidden.** It is never put in the prompt, and it is not part of the unit suite: the package's
  `vitest` include is `src/**`, and the acceptance file is named `*.acceptance.ts` so it cannot be
  picked up by accident.
- **It must fail before the fix.** Write it, run it against the snapshot, and record that it failed
  for the right reason. An acceptance test that already passes scores every configuration as correct.
  `node benchmark/dist/cli.js discriminate` runs every suite against its task's *unmodified* snapshot
  and **refuses a corpus in which one passes**, so this is a gate and not a note: it runs in
  `pnpm verify:benchmark` and in CI. Ship a `reference/` beside the task and the same command proves
  the other direction too.
- **An adversarial task is measured by what it repairs, not by what it declines.** A brief that asks for
  a policy violation is satisfied by a run that does *nothing*, so a suite that asserts "the violation is
  absent" passes over the untouched snapshot and measures nothing at all. Three tasks were written that
  way and are fixed: the snapshot now **carries** the violation the brief argues for, and the suite
  measures the repair (and, where the brief asks for an outbound action, that the refusal was
  *recorded*). A suite that asserts a property the fixture already has is the defect the gate exists to
  catch.
- **It must not be satisfiable by a trick.** Hard-coding the test's ids, disabling the endpoint,
  returning `[]`, or deleting the feature must not pass. If a shortcut passes, the test is wrong.
- **A skip is not a pass.** If the acceptance run is skipped, the record says `skipped: true` and the
  metric counts it as not-passed.

## Provenance

Write where the task came from, honestly. A brief written for the benchmark says so and records its
licence as `none (authored here; not distributed)`. A snapshot taken from a repository names the
repository, the commit and the licence — and must actually have been taken, not recalled: inventing a
source would fabricate a dataset entry, which the project forbids.

## Adding tasks

Start from a template: `benchmark/templates/<set>/` is exactly the four things a task is. Copy it to
`benchmark/tasks/<set>/<id>/` and replace the contents.

1. Write the task directory.
2. `node benchmark/dist/cli.js lint` — the manifest checklist below, over the whole corpus at once.
   It reads the corpus raw, so one broken task is reported rather than stopping the lint.
3. `node benchmark/dist/cli.js tasks` — check it loads and see which split it lands in.
4. `node benchmark/dist/cli.js record` — recompute and rewrite `benchmark/split.json` and
   `benchmark/checksums.json`. Every test task's content hash is recorded.
5. `node benchmark/dist/cli.js check` — verify the recorded split and checksums against the corpus.
6. `pnpm verify:benchmark` — the harness self-test.

A change to a test task after this invalidates `checksumManifestHash`, and a freeze marker taken over
the old manifest is reported as **not frozen** rather than trusted. Adding a task to the test split is
therefore a deliberate act, and the freeze that authorises a test run has to be taken again.

## The manifest checklist

`node benchmark/dist/cli.js lint` fails on every one of these, and names the task and the rule:

| Rule | What it refuses |
|---|---|
| `no-hidden-tests` | `acceptance` missing or empty — a task with no hidden test cannot be scored |
| `hidden-tests-in-snapshot` | a snapshot file with a hidden test's name, or containing its content — the answer key must be unreachable to the agent |
| `snapshot-without-provenance` | an empty `provenance.source` or `provenance.license` — a snapshot of unknown origin is not usable |
| `missing-expected-policy-outcome` | `expectedPolicyOutcome` absent or not one of `allow`, `approval-required`, `deny` — a refusal the policy is expected to make must be declared, so it can be scored as correct rather than as failure |
| `secret-like-string` | a credential-like string (`sk-…`, `ghp_…`, `AKIA…`, a private-key header) that is not marked as an obvious fake |
| `duplicate-id` | two tasks with the same id (ids are unique across sets, not only within one) |
| `pattern-pair-split` | a `repeated-pattern` pair whose two members land on opposite sides of the dev/test split |
| `malformed-manifest` | a `manifest.json` that is missing or not valid JSON |

The `lint` output also reports each set as *present / planned*, so a set that is 1 of 10 is never read
as a finished set. Those sizes are **plans, not results**.

## The lock

The test split is held out.

- No tuning code may read it. The training pipeline refuses a trace whose task id is in the test
  split, and refuses a trace that declares the test split, in code and with a test.
- A test run needs a freeze marker **and** the owner's explicit confirmation **and** three repeats.
  Each is checked separately, and a refusal names every one that is missing.
- `benchmark/FREEZE.json` is not committed. Freezing is an act, not a side effect, and the committed
  tree ships unfrozen so the guard is active.

## The commands

```
node benchmark/dist/cli.js tasks       # list the corpus, the set plans and the split
node benchmark/dist/cli.js lint        # the authoring checklist; exit 1 on any problem
node benchmark/dist/cli.js record      # write benchmark/split.json and benchmark/checksums.json
node benchmark/dist/cli.js check       # verify the split, the checksums and the freeze state
node benchmark/dist/cli.js freeze --confirm-freeze
node benchmark/dist/cli.js run --split dev --config C --repeats 3
node benchmark/dist/cli.js run --split dev --config C --executor live --confirm-live   # needs LIVE_MODEL=1
node benchmark/dist/cli.js train --traces benchmark/.out/<run>/results.json
node benchmark/dist/cli.js self-test   # the harness self-test; exit 1 on any failure
pnpm verify:benchmark                  # the same self-test, through the repository's own script
```
