# Dev-roster final verification — offline integrity fixes (2026-11-27)

Scope: the narrow offline continuation requested in
`benchmark/.out/DEV-52-FINAL-VERIFICATION-2026-11-27.md`, at base `859dc1e` on
`feat/pdf-proposal-completion`. It **did not** start a model benchmark, run a paid evaluation, execute
a test-split or held-out fixture, read hidden test contents for prompt engineering, add a stage, touch a
frozen artifact or raise/reset a budget. The pass ledger
(`benchmark/.out/live-pass.json`) is byte-identical before and after every check:

```
sha256 6DE77ABA055C200C60A9B8C109F532557D45DCCC680D0FD1A15063C40E77111C
{ "spentUsd": 1.7897467500000006, "runs": 134 }
```

## 1. The contract layer is gated by the authoritative split *and* corpus (blocker one)

### The defect

`benchmark/src/live-executor.ts` decided contract delivery with one condition —
`configuration.orchestration === 'adaptive'` — and applied `applyContractStrict` **before** the run's
`try` block. `semester-contract@2` was described as dev-only, but a real D/G **test-split** job is
adaptive too, so it could:

- receive a dev family's contract when the test task shares a `group` with that dev family; or
- have `applyContractStrict` **throw out of the executor** when its boilerplate family is undocumented,
  instead of recording a failed run.

`promptHash` also folded in `CONTRACT_VERSION` for every adaptive run, so a test/held-out record named
a contract it did not receive.

### The fix

One predicate decides delivery and the hash (`benchmark/src/live-executor.ts`):

```ts
export function isContractScope({ task, split }: ContractScope): boolean {
  return split === 'dev' && corpusOfSet(task.manifest.set) === 'semester';
}
export function usesContractLayer(configuration, scope): boolean {
  return configuration.orchestration === 'adaptive' && isContractScope(scope);
}
```

- `split` is the run's own validated split (`RunInput.split`, selected by `runSplit` from the corpus's
  recorded split); the corpus comes from the task's immutable set metadata (`corpusOfSet`), not a
  caller-supplied string. Both are required, so a shared-family test task and a non-semester task are
  out of scope.
- `applyContractStrict` moved **inside** the run's `try`, so a dev boilerplate brief the layer does not
  document is a **recorded failed run** with a reason and no model call, never an exception escaping the
  executor.
- `promptHash(configuration, { task, split })` calls the same `usesContractLayer`, so the hash names
  `semester-contract@2` exactly where the prompt carries it.
- Outside that scope the baseline `spec.md` is delivered unchanged for every configuration; A/B/C keep
  the frozen S2 prompt, and governance, independent review, routing and held-out/access gates are
  untouched. The contract remains public `spec.md` semantics only — `UNDERSPECIFIED` still records the
  dev families whose exact asserted value no public source determines, and no hidden value was
  reintroduced.

### The proof (`benchmark/src/contract-scope.test.ts`, 5 tests)

Every fixture is **inert and synthetic**, written to a temporary semester corpus; the hidden file
carries only a sentinel. No real dev/test fixture is read or executed; the transport is an injected fake.

- The predicate requires both dimensions: semester+dev true; semester+test false; benchmark+dev false;
  heldout+test false. D and G are in scope on dev and out of scope on test; C is never in scope.
- A semester **dev** run's actual first model message (the plan prompt) contains `## Public contract`
  and `semester-contract@2`, contains the original boilerplate brief, and contains no sentinel.
- A **test-labeled** task of the same family receives the baseline brief, no contract heading and no
  contract version. Its `promptHash` differs from the dev record, and equals a non-semester dev task's
  hash under the same configuration — proving the hash uses the same predicate rather than the split
  string alone.
- An undocumented boilerplate family on **dev** is `outcome: failed` with “has no public contract” and
  **zero** model calls; the same family on **test** runs normally with the untouched baseline brief.

`contracts.test.ts` (24) still passes unchanged, including the hidden-value extraction, the exact
`@1` literal checks, the underspecified record and the whole-prompt leak check.

## 2. Single-runner safety for the dev launcher (blocker two)

### The audit at `859dc1e`

There was **no** real single-runner guard. Two launchers could both pass the
`Test-Path $preflightOut` check (a TOCTOU check), consume the same `benchmark/.out/live-pass.json`
headroom, and append to the same results tree. The output directory defaults are deterministic
(`benchmark/results/dev-restart-full-2026-11-27`, `…-pyresearch-2026-11-26`, and per-set batch names),
so two independent invocations also collided on artifacts and traces.

### The fix (`scripts/run-dev-restart.ps1`)

- A repository lock (`benchmark/.out/dev-restart.lock`) is taken with an **atomic** create
  (`New-Object System.IO.FileStream(…, CreateNew, Write, None, 4096, DeleteOnClose)`) **before the
  first child process** (the production preflight). `FileShare.None` keeps a second launcher out for the
  whole invocation, and `DeleteOnClose` makes the close itself remove the file, so there is no
  close-then-delete window in which a new launcher could create a lock this one would then remove.
- The stream is disposed in `finally` on normal completion and on error, guarded by
  `if ($null -ne $lockStream)`, so a launcher that was refused can never release the owner's lock. There
  is deliberately **no** separate `Remove-Item` for the lock.
- The refusal names the lock, the shared ledger and the output tree. A **leftover** file (an older
  launcher's, or one whose handle did not close) is a refusal and a deliberate manual recovery after
  confirming no `node benchmark\dist\cli.js run` is active. The script never inspects or kills another
  process (`Stop-Process`/`taskkill` are absent).
- A real defect surfaced while testing the guard: the refusal path tried to read the owner's lock file,
  which a live launcher deliberately holds with `FileShare.None`, so the I/O error replaced the refusal.
  It now reads the owner defensively and always emits the single-runner message.
- **Hard-termination check (measured, scratch path):** a throwaway holder opened
  `%TEMP%\cc-hardkill-lock-test.lock` with `DeleteOnClose`; `Stop-Process -Id <that holder> -Force` gave
  `before-kill=True`, `after-kill=False`. Windows removed the lock when the killed process's handle
  closed, so a normal hard kill does not leave a stale lock. (Killing a wrapper PID instead of the
  PowerShell child left the file held, which is why the check names the holder's own PID.)

### The measured checks (offline; no `-Live`, no key, no spend)

New distinct artifact/trace paths were used; each run wrote its own `RESTART-PREFLIGHT.json`.

| Invocation | Result | Exit |
|---|---|---|
| lock held by another process, then `-Scope full` | refused with the single-runner message; **no preflight written**; holder's lock untouched | **1** |
| `-Scope full -Out …-full` | production preflight OK; 52 tasks; real ledger `$1.789747 + $11.96` → `fits false`; refused, names fitting batches; lock released | **1** |
| `-Scope sets -Sets semester-python-bugfix` | production preflight OK; **13** tasks; `$12.56` fits; prints the live command; lock released | **0** |
| `-Scope sets -Sets <the other six sets>` | production preflight OK; **39** tasks; `$12.56` fits; prints the live command; lock released | **0** |

13 + 39 = 52: the two disjoint dev batches cover the roster, and both pass the **unchanged** `$12.56`
cap on the real ledger. The full scope still does not fit one invocation and is refused, never reset.
The ledger SHA256 was identical before and after all four checks, and no lock file remained. The three
`RESTART-PREFLIGHT.json` artifacts were regenerated with the final `DeleteOnClose` launcher and are
byte-identical to the committed ones.

## 3. Focused regressions and affected gates (exact commands, exit codes)

Run in this checkout on 2026-11-27. No Docker benchmark, no model call, no test/held-out fixture.

| Command | Result | Exit |
|---|---|---|
| `pnpm --filter @buildasaas/benchmark typecheck` | PASS | 0 |
| `pnpm --filter @buildasaas/benchmark build` | PASS | 0 |
| `pnpm --filter @buildasaas/benchmark exec vitest run src/contract-scope.test.ts src/contracts.test.ts src/dev-launcher.test.ts --maxWorkers=1 --minWorkers=1` | PASS — 43 (5 / 24 / 14) | 0 |
| `pnpm --filter @buildasaas/benchmark exec vitest run src/live-executor.test.ts src/restart-preflight.test.ts --maxWorkers=1 --minWorkers=1` | PASS — 109 passed, 1 skipped | 0 |
| `pnpm --filter @buildasaas/benchmark exec vitest run --maxWorkers=1 --minWorkers=1 --exclude src/self-test.test.ts` | PASS — 575 passed, 11 skipped (2 Docker-gated files) | 0 |
| `pnpm --filter @buildasaas/benchmark exec vitest run src/dev-launcher.test.ts src/research-handoff.test.ts src/dev-blocks-diagnosis.test.ts src/context-budget.test.ts` | PASS — 32 (14 / 9 / 5 / 4): the supervisor-named suites | 0 |
| `pnpm --filter @buildasaas/runtime exec vitest run src/agent-path-retry.test.ts src/orchestration/router.test.ts src/orchestration/router-v2.test.ts` | PASS — 24 (10 / 10 / 4): retry and router preserved | 0 |
| `pnpm typecheck` | PASS — 52/52 tasks | 0 |
| `pnpm lint` (first run) | **FAIL** — 2 `no-unnecessary-type-assertion` errors in the new test | 1 |
| `pnpm exec eslint benchmark/src/contract-scope.test.ts …` (after the fix) | PASS — 0 errors | 0 |
| `node benchmark/dist/cli.js check --corpus semester` | PASS — split OK (52 dev / 99 test); checksums OK (test split `4b65121a138b01bfd92043003b27483eff85d3e8611b1e4040266f1b511a5f68`); test run REFUSED (no freeze marker) | 0 |
| `git diff --name-only 859dc1e..HEAD -- benchmark/semester/tasks benchmark/semester/split.json benchmark/semester/checksums.json benchmark/.out` | **no output** — no frozen input, corpus record or ledger path changed | 0 |
| ledger + `git status` after the commit | SHA256 `6DE77ABA…40E77111C`; only the two preserved capstone `build-context/` paths remain untracked | 0 |

The work is committed in four slices: `e34a664` (`fix(benchmark): gate the contract layer on split and
lock the dev launcher`), `85c4106` (the frozen-input/ledger proof), `51942fb`
(`fix(dev-launcher): make the single-runner lock close-atomic`) and `39a9559` (the supervisor-named
suites). The full benchmark suite is 575 passed (was 567): +5 contract-scope and +3 launcher-guard
tests. The lint failure was a real finding in this change and is recorded rather than hidden; the
assertions were removed and the re-run is clean. Frozen inputs, the split, `checksums.json` and the
operative ledger were not changed.

## 4. What this does not claim

- **No 52/52 and no new live score.** A live measurement is a separate owner-authorised action. The
  launcher's 13- and 39-task gates fit the unchanged cap, but nothing was spent or run.
- **No test-split or held-out execution**, and no hidden test content was read. The new regression
  fixtures are synthetic and inert.
- The four `UNDERSPECIFIED` dev families still cannot be guaranteed to pass a live suite: their hidden
  suite pins an exact value no public source determines, and the prompt states the general behaviour
  without the literal.
