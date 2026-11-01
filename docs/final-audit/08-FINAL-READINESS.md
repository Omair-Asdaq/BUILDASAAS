# Final readiness — verdict 2026-11-01

## Verdict: **NOT READY** for deployment

Every claim below is tied to a command that was run on committed tree `8daf142`, or is named as a gap.
The verdict is not a statement that the new code is wrong: the new recovery path (FA-048), the
mixed-version drain guard (FA-049) and the FA-045 concurrency fix are implemented, and each is shown
failing before its fix and passing after it. It is a statement that the system as a whole does not yet
meet the deployment bar the audit set for itself — external fencing, exactly-once effects, a live-model
comparison, a complete failure matrix and a fully green single-command gate are all still outstanding.

Nothing was pushed, deployed or published. No model provider was called and nothing was spent.

## What is proven, and by what

| Claim | Evidence |
|---|---|
| The commit builds and typechecks | `turbo run build typecheck --force --concurrency=1` → **54/54 tasks, 0 cached**, exit 0 — in the working tree and again in a `git archive` copy of `8daf142` |
| Every package's suite passes | 27/27 packages exit 0 — **1,573 passed / 26 skipped**, one package at a time, `NODE_ENV=test`, `--maxWorkers=1 --minWorkers=1`, isolated PostgreSQL/Redis. The 26 skips sit behind four gates; every gated suite was then run with its gate open and passed (workflow + Redis 22/22, sandbox 5, agent-path sandbox 3, deployment compose 3, acceptance image 8/8) |
| Service-gated suites actually run | `node scripts/verify-db.mjs` → **27 gated suites / 7 packages, 24 RAN, 3 named GATED OFF**, exit 0; the 3 were run manually (`SANDBOX_DOCKER=1` ×2, `DEPLOYMENT_DOCKER=1`) → 5 + 1 marker skipped, 3, 3 |
| The acceptance image scores against the real runner | `LIVE_ACCEPTANCE_DOCKER=1` benchmark suite → **8/8**, exit 0 |
| The agent path's live wiring works without a provider | `corepack pnpm verify:live` → **9 checks**, exit 0, deterministic fake model, no network |
| The new tests fail without their fixes | FA-045: 2 interleave regressions fail with the whole-row write restored. FA-049: 7 fail (all 3 real PostgreSQL+Redis cases) with the refusal neutralised. Both restored green |
| Operator recovery works against PostgreSQL | `recovery.integration.test.ts` 8 passed — listings, evidence-gated verdicts, `already-terminal`, dispatch payload cleared, escalation leaving the claim untouched, `PostgresEventLog.verify()` valid, run-store `run-store.test.ts` 11, API routes 24 |
| The drain/epoch guard works against PostgreSQL + Redis | `drain.integration.test.ts` 3, including `bootstrapWorker` refusing to boot beside a live consumer and recording `0019_effect_claim_owner` once drained |
| The committed tree runs as a system | Offline install (`--frozen-lockfile --offline`, 6.5 s), build, then real API → BullMQ → real worker on a fresh database: `serve:smoke` run `succeeded`; a fake-model run `run-fe1fe7a1…` `succeeded` with 6 events, 3 `model.usage`, 1 applied `stage_effect` row with an `owner_token`, event chain valid. Evidence: `evidence/demo-2026-11-01-fake-model/` |
| The benchmark harness is sound and reproducible | `self-test` → **54 checks**; synthetic A/B/C on the test split (144 runs each) with paired bootstrap and sign test; a re-run of A produced a byte-identical results file. Evidence: `evidence/benchmark-2026-11-01-offline/` |

## Named gaps — each one blocks READY on its own

1. **No external fencing, no exactly-once effects.** `owner_token` fences ledger mutations *between
   attempts* only: it is not a lease, and an effect that already ran is untouched by it. An ack lost in
   flight is still a duplicate execution (R7). Nothing in this session changes that, and the readiness
   claim must not imply it.
2. **A claim whose outcome is unknown can never be resolved, only recorded.** Operator resolution writes a
   `failed`/`unresolved` verdict and an escalation record and never re-applies, releases or re-owns. That
   is deliberate (re-running an unknown effect is worse), but it means an operator verdict does not by
   itself make a run re-runnable, and the evidence field is an attestation the system cannot verify
   (FA-048 residual). `GET /api/recovery/stalled` lists every stalled claim with no project scoping and no
   paging beyond `limit`.
3. **Mixed old/new workers are refused, not made compatible.** The boot-time check depends on what the
   queue can report: a Redis without `CLIENT SETNAME` yields no worker count, a dead worker's locked job
   makes the check refuse until the lock expires, and a rollback to a pre-`0019` build is not detected
   because the stored epoch already matches (FA-049 residual). The documented rollback needs a deliberate
   epoch change, and nothing enforces that.
4. **No live-model evidence in this session, and the benchmark comparison is modelled, not measured.** The
   A/B/C comparison used the harness's synthetic executor, which stamps every record *"a modelled result,
   not a scored one"*. A live comparison needs `LIVE_MODEL=1`, provider keys and an approved per-route
   spend cap — no spend was approved, so none was attempted. The last live run on record predates this
   commit.
5. **The failure matrix is largely unexercised.** `07-KNOWN-LIMITATIONS.md` still records model API
   failure, model timeout, malformed model output, budget exhaustion, sandbox startup failure,
   cancellation, a PostgreSQL outage during execution and revision-limit exhaustion as not tested end to
   end. A skipped or unrun scenario is not a pass.
6. **Policy binding and identity gaps remain.** Several handlers are not bound to their policy
   action/resource (FA-013); project identifiers are caller-supplied; approval-held internal calls fail
   instead of entering the approval inbox; other model ports can ignore the supplied guard. General policy
   isolation must not be claimed.
7. **Benchmark and gateway accounting are incomplete on some paths.** Gateway reservations for unknown
   provider usage are held in memory, and several benchmark paths still omit usage accounting.
8. **The single-command full-tree gate cannot run on this host.** 7.7 GB RAM with ~0.6 GB free: a
   `turbo run test --force --concurrency=1` OOMs a Vitest worker after the benchmark. The matrix above is
   per package plus the benchmark package, and it was run that way deliberately. One Docker-gated suite
   also timed out once under that pressure (`sandbox timed out and Docker cleanup did not finish`) and
   passed on retry after a stray compose container was removed — recorded as host load, not repaired code.
9. **Nothing is deployed or live.** No push, deployment, publication or provider call was made. There is no
   production soak, no rollout rehearsal against a real queue, and no rollback rehearsal.

## What would move the verdict

A real lease/fencing protocol (or an explicit decision that at-most-once is the product's contract), a
resolution path that can safely re-arm an effect after an operator *establishes* its outcome, an
epoch/rollback interlock that a pre-`0019` build cannot bypass, an approved live A/B/C comparison, the
`07-KNOWN-LIMITATIONS.md` rows exercised end to end, and a gate that runs in one command on a host with
enough memory.
