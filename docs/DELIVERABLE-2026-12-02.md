# Semester deliverable — how it was built and verified

The distributable is `BUILDASAAS-semester-2026-12-02-d92b677.zip`, beside this repository (not inside
it — it would double every clone).

| | |
|---|---|
| Commit | `d92b677` (`d92b67731a8402996b1cc3fd7781b67e19523f1e`), branch `main` |
| Size | **15.3 MB**, 5,112 files |
| SHA-256 | `3ABEF76E6DC3EE3BAF2DD11BAB5E67656CD2EB541CEEA5CD95D0760F551C8D9B` |
| Built from | `git archive HEAD` — the tracked tree only, never the working directory |

An archive cannot contain its own final hash, so **the authority for what a given zip holds is
`COMMIT.txt` inside it**, written at build time. The table above is that file's content for the build
described here.

## What is and is not in it

In: every tracked file at that commit — source, the 151-task semester corpus, the benchmark harness, the
docs, `FINAL/`, and the committed run records under `benchmark/results/`.

Out: `node_modules`, `dist/`, `.turbo/`, coverage, and all gitignored local state — the two local notes
files, the `benchmark/.out/` run directory, and any `.docx`. The extraction had **no `node_modules`**,
which is the check that the archive is a clean tree and not a snapshot of this machine.

Two files are added to the archive that are not tracked in this repository: a read-me that applies the
package in one command, and a commit note naming the commit it was built from.

## How it was verified, not assumed

The zip was extracted to an empty directory and the gate was run **from the extracted copy**:

```
pnpm install --frozen-lockfile --store-dir <fresh>   # exit 0 — the lockfile is complete and consistent
pnpm verify                                          # exit 0 — 54/54 tasks, verify:docs OK,
                                                     #          benchmark 50 test files passed / 2 skipped
```

`--frozen-lockfile` passing matters: it is what CI runs, so a stale or missing lockfile fails there
rather than locally. Running `pnpm verify` from the extraction — rather than from this checkout — is what
proves the zip stands on its own.

The `sandbox: the host failed to launch ... try N of 4` lines in that output are the expected stderr of
the retry test in `live-executor.test.ts`, not a failure.

The extraction test earned its keep. On the first attempt the gate failed in two places, neither of which
is visible from this checkout:

1. **`verify:docs` named paths that exist only on this machine.** The deliverable note listed the two
   gitignored notes files by name, so the claim was true here and false inside the package. Reworded.
2. **The rollup package installed incomplete from this machine's package cache.** Its dist directory
   arrived with 3 files instead of 9, so the entry module was absent and the `discriminate` self-test
   could not spawn vitest — 2 of 64 checks failed. Reinstalling from the **same** cache reproduced it;
   reinstalling with `--store-dir <fresh>` fixed it (9 files, 64/64 checks, full gate exit 0). The cache
   is corrupt for this package, not the zip.

If a fresh install fails on a missing module deep inside the installed tree, that is the package cache
and not this archive: install again pointing at an empty directory with `--store-dir`, or run the package
manager's own cache-pruning command, then retry.


## Rebuilding it

```bash
git archive --format=tar --prefix="BUILDASAAS-semester-<date>-<sha>/" -o tree.tar HEAD
tar -xf tree.tar && rm tree.tar        # then add READ-ME-FIRST.md and COMMIT.txt
Compress-Archive -Path "BUILDASAAS-semester-<date>-<sha>" -DestinationPath "...zip"
```
