# Protocol C-revised — prospective pre-registration and label provenance

Pre-registered: **2026-11-23**. Protocol id: **`semester-2026-v2`** (`benchmark/src/protocol.ts`).
Machine-readable and printable without running anything: `node benchmark/dist/cli.js protocol`.

This record exists for one purpose: to state, prospectively and provably, that **adaptive configuration D is
the full system**, that the academic label for it from now on is **C (revised)**, and that **no historical
result is renamed, re-run, or rewritten** to make that true. It is written *before* any C-revised run. Only
configuration A has been run under this protocol (see `benchmark/results/a-dev-2026-11-23/`).

## 1. The mapping, and why it is not a rename

| Name | What it has always been | Status now |
|---|---|---|
| **historical C** | the fixed mesh: every run reviewed, fixed context, no routing, no escalation | **compatibility only**; not a candidate for any newly designed experiment |
| **historical D** | the adaptive orchestration: per-task routing, adaptive context, a typed plan, escalation on evidence | **the full system**; prospectively re-labelled **C (revised)** |
| **C-revised** | *prospective label only* — it is the D implementation run under the new protocol | a **new** label for **new** runs |

The code carries this verbatim (`PROTOCOL_PROVENANCE`, `ARM_CONFIGURATION['C-revised'] = 'D'`,
`PROTOCOL_LABELS['C-revised']`). `resolveProtocolArm({ arm: 'C-revised' })` returns a configuration whose
`id` is **`D`** — so a new run records `D` in its data and `C-revised` in its protocol label, and the two are
the same implementation with the mapping written down. `protocol.test.ts` asserts:

- `resolveProtocolArm('C-revised').configuration.id === 'D'`;
- `mapping === { arm: 'C-revised', configurationId: 'D', historicalLabel: 'D — adaptive orchestration' }`;
- the resolved log contains `no recorded D run is relabelled`;
- `ARM_CONFIGURATION['C-revised'] === 'D'`.

**What the mapping explicitly forbids.** No earlier D run is renamed to C. The H/H2 results, the S2
comparison and the configuration-F/G runs keep their own labels forever; a reader holding those papers is
never misled. The self-test (`benchmark/src/self-test.ts`) enforces the same two checks on every
`pnpm verify:benchmark`, so a change that broke the mapping would fail the gate.

## 2. Historical evidence: proven untouched

These files are the launch gate and the historical results. They were **not** modified by this work: the
tree diff from the pre-work baseline (`08d4031`) to `HEAD` over every historical path names **no file**, and
each hash below is unchanged.

| Artifact | SHA-256 (unchanged since `08d4031`) |
|---|---|
| `benchmark/lessons/lessons.json` (C's frozen lessons, S2 freeze hash) | `4aeb4c50f146c67080f47c3e0e92e858886faaf2c5ed226693a4a0178ab65e43` |
| `benchmark/routers/router-1.json` (D's pre-registered router) | `653a9d7c15028ec107aad275152fadcc7c5e12d5fda03c40190cddcdf48395e1` |
| `benchmark/split.json` (the consumed dev/test split) | `3dc66365fc9309f6ea6125f171bbd7ef7a1312b7fd94ba80a3b458e531750ec3` |
| `benchmark/checksums.json` | `074622b5cb3449e0914033cd756c49ad17577c6c0d2fdb71f782b7aae6347cd4` |
| `benchmark/heldout/FREEZE.json` (set H's freeze marker) | `c532cdea65207a7cd80d19b90a40f0d369c88b10cf9f7fcb0d0153c8460d8dbf` |
| `benchmark/heldout/checksums.json` | `8fe32e53ee2211081acf2281d0513430978a9c989691cf1ac8b287cbd000382f` |
| `benchmark/heldout/split.json` | `11d998918b6c98435c39bc8abc105be064828117d4ff9d96f6215623ba2506ed` |
| `benchmark/results/s2-2026-11-07/` (frozen A/C/D comparison) | untouched (directory; `git diff 08d4031 HEAD` names no file in it) |
| `benchmark/results/g-2026-11-08/` (paid D/G dev run) | untouched (directory) |
| `benchmark/tasks/`, `benchmark/heldout/tasks/` | untouched (directory) |

Reproduce the first claim:

```bash
git diff --name-only 08d4031 HEAD -- \
  benchmark/heldout benchmark/results/s2-2026-11-07 benchmark/results/g-2026-11-08 \
  benchmark/lessons benchmark/routers benchmark/split.json benchmark/checksums.json benchmark/tasks
# (no output: not one historical file changed)
```

`benchmark/src/protocol.test.ts` pins the same hashes in `HISTORICAL_HASHES`, so a change to any of them
fails the test suite, not just this document.

## 3. What "the new primary full system" means, and what it does not

- **It means** every newly designed experiment \((B,)\) C-revised and its ablations run the **D** code path.
  Historical C is not improved and not re-run. This is enforced by `ARM_CONFIGURATION`.
- **It does not mean** any past number changes. The frozen S2 comparison stands as recorded — including
  its **NOT MET** result for hard-set superiority (criterion 2, lower bound `−2.8 pp`). That result is
  quoted, never reopened.
- **It does not mean** a superiority claim. Criterion 2 of this protocol is descriptive: C-revised must
  show a difference over A that the records show, or a null result is reported as a finding.

## 4. Order of operations, to keep the label honest

1. A dev baseline (done: 12/12, `benchmark/results/a-dev-2026-11-23/`).
2. B dev, then **C-revised dev** (`--config D`), then each ablation — separately, each pre-registered here
   first.
3. A paired comparison with `compare` over the same tasks, model, tools and budgets.

Commands for steps 2–3 are in `benchmark/results/a-dev-2026-11-23/README.md`. A held-out or test-split run
additionally needs the freeze marker, the owner's `--confirm-test`, and three repeats; it is not attempted
here.

## 5. Evidence commands

```bash
node benchmark/dist/cli.js protocol     # prints the mapping, arms, sizes and criteria; runs nothing
pnpm --filter @buildasaas/benchmark exec vitest run src/protocol.test.ts
node benchmark/dist/cli.js self-test    # includes the two protocol checks
```
