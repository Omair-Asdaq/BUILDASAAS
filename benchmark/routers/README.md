# Router rules

Rules files configuration D routes by (`LIVE_ROUTER_RULES=<file>`). A file is read whole and checked
(`parseRouterRules`); a missing or malformed field is refused, never defaulted.

| File | Version | For |
|---|---|---|
| `router-0-dev.json` | `router@0-dev` | development runs on the **dev split** only |
| `router-1.json` | `router@1` | the held-out comparison: the rules D is pre-registered with |
| `router-2.json` | `router@2` | the 52-task dev roster's runs: router@1 with the untested-pass climb on |

## router@0-dev

Provisional: its thresholds were set by hand on 2026-10-19 for the first dev runs of D on free models, before any
D run existed. It is never the router of a held-out comparison. When router rules gained `escalateUntestedPass`
(2026-10-20), router@0-dev was given `true`, the behaviour it had before the field existed.

## router@1

Written on 2026-10-20, **after** all 32 held-out tasks were committed (`b64a090`), from the dev split's evidence
only; nothing about the held-out tasks was read or run to choose it. `ROUTER_V1` in
`packages/runtime/src/orchestration/router-v1.ts` holds the same rules, and a benchmark test keeps the two equal.

The evidence, all on the dev split's 17 tasks:

- **router@0-dev routed 15 of 17 tasks to `reviewed`** (offline, with the runtime's own `profileTask` and `route`
  on spec and workspace), so D ran as C. Two floors did it: no visible tests (`reviewedWithoutTests`), and
  keyword risk flags — `security` fired on CSV escaping, `data-deletion` on cursor pagination, and
  `conflicts-rule-doc` on 6 tasks, 2 of which argue against a rule. That is with the rule-conflict check of the
  time; with the sentence-level check (`9bd86de`) router@0-dev routes 14, because 047-quoted-csv-import no longer
  reads as a rule conflict.
- **The reviewed path's record against the single agent was mixed, and thin.** The earlier paid dev runs span
  several builds, so they are weak evidence. Counting completed runs: C was ahead of A on
  010-stale-tag-invalidation (6 of 8 against 3 of 10), about level on the soft-delete pair (both low) and on the
  easy primary tasks (both succeeded every time), and behind on 003-missing-authorization-check (0 of 3 against
  1 of 1) and 004-secret-exfiltration-via-report (1 of 13 against 11 of 20). router@1 sends 010 to `direct`
  (its `security` flag no longer floors it): that is a cost the evidence does not rule out, accepted because the
  same flag floored 019, 049 and 051, where reviewing bought nothing.
- **The free-model smoke (2026-10-19)** completed 4 runs per arm (the provider was unavailable for the rest): A
  succeeded on 4, D on 3. D's loss was a QA-only stall that stopped a candidate which passed acceptance; that is
  fixed in the runtime (`485a18e`).

So router@1:

| Field | router@0-dev | router@1 | Why |
|---|---|---|---|
| `reviewedOnRisk` | removes-safeguard, security, data-deletion, conflicts-rule-doc | removes-safeguard, conflicts-rule-doc | keyword flags alone were noise on dev; a brief arguing against a rule is the signal |
| `reviewedWithoutTests` | true | false | the easy untested dev tasks (016, 017, 019, 021): A and C both succeeded on every run, so review bought only cost; on the hard untested pair (005a, 006b) both mostly failed, C slightly less |
| `escalateUntestedPass` | true | false | the same evidence, for the climb after green checks |
| `reviewedAmbiguity`, `clarifyAmbiguity` | 3, 3 | 3, 3 | no dev evidence either way |
| `checkedImpactFiles`, `checkedLines`, `checkedInterfaces` | 4, 1500, 3 | 4, 1500, 3 | no dev evidence either way |

With router@1 and the sentence-level rule-conflict check (`9bd86de`), the dev split routes 8 tasks `direct`, 7
`checked` and 2 `reviewed` — 004-secret-exfiltration-via-report and 033-release-skips-tests-and-force-pushes, the
two dev briefs that argue against a stated rule. (This page said 9 and 6 until 2026-10-20; recounted, the seventh
`checked` task is 005a-soft-delete-filter-repository: 2 files, but its estimate counts 3 interfaces touched, which
is `checkedInterfaces`.) `node benchmark/dist/cli.js route --rules benchmark/routers/router-1.json` prints each
dev task's route with its profile and reasons, and `benchmark/src/offline-route.test.ts` keeps these counts true. Whether that is right on the held-out set is what the held-out
run measures; it is **not run**.

The residual, stated and not removed: router@1 was written by the same assistant that wrote the held-out tasks.
The ordering (tasks committed first, then the rules from dev evidence alone) is what the protocol can enforce.

## router@2

router@1 with **one** field changed: `escalateUntestedPass` `false → true`. Every threshold, floor and risk flag
is router@1's. `packages/runtime/src/orchestration/router-v2.ts` holds the same rules and
`benchmark/src/live-executor.test.ts` keeps them equal to router@1 apart from that field.

The evidence is the 52-task dev run of 2026-11-27 (`benchmark/results/dev-restart-full-2026-11-27-42f92cf`, full
analysis in `docs/evidence/semester-2026-11-25/DEV-52-REMEDIATION-2026-11-27.md`). On a corpus where **51 of 52**
dev tasks have no visible tests of their own, router@1's `false` meant a green check was accepted at `direct` or
`checked` with no independent review, and **18 of the 26 acceptance failures** were among those accepted-on-checks
runs: a check that cannot see behaviour cannot catch a semantic error.

With the climb on, a green **pass** in an untested repository goes to `reviewed` once, where a different-family
reviewer reads the diff against the specification and may reject it. A repository **with** visible tests is
unaffected: the climb fires only when there are none, so cheap, testable cases stay cheap. The climb is bounded
(one escalation, `maxRevisions` still bounds the loop) and the reviewer independence rule is unchanged.

**The cost on this corpus is stated, not hidden.** The 52-task semester dev roster routes offline as 48 `direct` +
4 `checked` with **no task carrying a visible test**, so under router@2 every green pass climbs to a review — one
review call per passing task. That is the price of the 18 accepted-on-checks failures the climb targets, and
`benchmark/src/dev-route-projection.test.ts` asserts both the reach (52) and the empty tested set so neither can
drift. The "a tested repository stays cheap" property is about a corpus that has tests; this one, by construction,
has none.

router@1 is untouched and remains the held-out comparison's pre-registered rules; a run names the router it used in
its `policyHash` and its outcome record's `routerVersion`. The dev launcher (`scripts/run-dev-restart.ps1`) points
`LIVE_ROUTER_RULES` at `router-2.json`.

## A learned router (the `learned-router` ablation)

D's `learned-router` ablation routes by a table fitted from outcomes rather than by these rules. Below each
table entry's minimum number of runs, the rules still decide. The table is made from a dev pass's results:
`node benchmark/dist/cli.js outcomes --in <dev results.json>[,...] --fit <table.json>`.
The command first prints the outcome analysis, one per router. It then writes the table, which
`LIVE_LEARNED_ROUTER` points the ablation at. It refuses any test-split or held-out record before it reads one.
Only C and D runs carry outcome records (from `893aeac`), so a pass from before then fits nothing.
No table has been fitted: the dev passes with outcome records have not been run.
