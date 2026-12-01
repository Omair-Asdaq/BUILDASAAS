# Offline remediation verification — 2026-11-26

This pass implements and verifies the offline remediation in
`benchmark/.out/HARNESS-RESTART-HANDOFF-2026-11-26.md`. Everything below ran offline in this checkout:
**no provider call, no Docker benchmark run, no test-split or held-out execution, no deployment, no
approval decision.** The benchmark stays paused. The prior campaign data, results, approvals, ledgers and
historical evidence are preserved; the two artifacts whose content is derived from live state
(`APPROVAL-PACKET.json`, `COST-AND-THROUGHPUT.json`) were regenerated, and their exact prior bytes are
kept as `APPROVAL-PACKET-pending-2026-11-25.json` and `COST-AND-THROUGHPUT-single-scope-2026-11-26.json`.

## 1. Approval packet — both a pending and a genuinely completed run

The failure, reproduced first: `campaign-gates.test.ts` exited 1 because the committed live run was
`phase: completed` with `approval: approved` (commit `8502e11`), and the packet hard-required
`awaiting-approval`/undecided — so a genuine completed state was reported as a failure.

The repair (`benchmark/semester/approval-packet.mjs`, schema 2) classifies the run from disk:

- **`pending`** — phase `awaiting-approval`, state approval `outcome: null, decidedBy: 'pending'`, the
  durable record undecided, nothing redeployed/rolled back. The packet offers the decide/resume commands
  and asserts nothing was decided.
- **`decided`** — the durable record carries a real decision, the state and durable outcome agree, and the
  run is where that decision leads (`completed` + redeployed + lesson retrieved for `approved`; `recovered`
  + not redeployed + rolled back for `denied`). The packet records the decision, offers **no** second
  decision, and states the store refuses one.
- **`inconsistent`** — anything else is refused, naming every disagreement.

`APPROVAL_EXPECTED` can pin the state a reader is told to expect; a consistent run of the other state is
still refused. The action gate is proved, not assumed: a new test copies the decided run's
`state.json`/`approvals.json` into a temp dir and calls the real `decideCapstone`, which throws
`already decided` and leaves the first decision standing (the committed record is never touched).

## 2. Cost-estimate — per-scope ledger attribution

The failure, reproduced first: `cost-estimate.test.ts` exited 1 because the shared ledger now records
**82 runs / $0.91424475** — 79 dev-campaign rows ($0.90729625) **plus** the 3 capstone attempts
($0.0069485) — while the gate demanded the ledger equal the capstone attempts alone.

The repair splits the rule out into a pure, tested module (`benchmark/src/ledger-attribution.ts`,
9 deterministic tests) and wires `cost-estimate.mjs` to it:

- each scope names its runs (`runKeys`) and cost; the capstone scope is exactly the 3 live attempts, the
  development-campaign scope is the recorded dev rows;
- a run key in two scopes (a double count) is **refused**; a scope claiming more money or runs than the
  ledger holds is **refused**; a scope whose run count disagrees with its keys is **refused**;
- spend the named scopes do not explain is reported as `unattributed`, named, never hidden;
- no cap is changed and no ledger write is added.

The real ledger reconciles exactly: `$0.91424475 / 82 runs` = `$0.91424475 / 82 runs` attributed,
`$0 / 0 runs` unattributed.

## 3. Acceptance image — rebuilt to a distinct immutable identity

The local `buildasaas-acceptance:2` did not match the committed checker: its `/opt/acceptance/check.mjs`
was `f53afe75…` (a hard-coded compiler path) while commit `5858a27` ships `f4f83541…` (a resolved compiler
path). `suite.mjs` and `run.mjs` also differed (`1e02f4dd…`, `9e25ad90…` vs `12605101…`, `38a4b273…`).

Rebuilt from the current source as **`buildasaas-acceptance:2-f4f83541`** (content id
`sha256:62631f4bb8325fc0a0ab402bbf4b8b8ec32db8be5aa73de30af824bfc38bf0f6`). The historical `:2` tag is
left untouched. `benchmark/semester/acceptance-image-verify.mjs` verifies it: every entry point's sha256
in the image equals the committed file, and `check.mjs` discriminates ordinary TypeScript — a valid file
exits 0, a real type error exits 2 with the compiler's `TS2322` diagnostic, an empty workspace exits 2
refusing to report a pass. The same script on `:2` exits 1 naming all three stale files, so the gate can
fail. Variables documented in `.env.example`: `LIVE_AGENT_IMAGE`, `LIVE_ACCEPTANCE_IMAGE`,
`LIVE_PYTHON_ACCEPTANCE_IMAGE`, `LIVE_AGENT_CHECKS`, `LIVE_ACCEPTANCE_COMMAND`.

## 4. Development-only restart — plan and preflight

`benchmark/semester/restart-preflight.mjs` (writes `RESTART-PREFLIGHT.json`) and
`scripts/run-dev-restart.ps1` (defaults to preflight; `-Live` is a separate action).

- **Scope:** the 18 dev tasks in the two affected sets (`semester-python-bugfix` 13,
  `semester-research` 5), enumerated from `split.json` + manifests; configuration D (prospective
  C-revised); 2 capped routes; 1 repeat.
- **Routes:** `deepseek/deepseek-v4.1-flash` (family deepseek) coder, `z-ai/glm-5.3-flash` (family zai)
  independent reviewer.
- **Previous token budget:** `LIVE_BUDGET_TOKENS=400000` per run; `LIVE_AGENT_MAX_TOKENS=16384` per
  completion (one ×2 truncation retry → 32768). Worst measured dev run: `py01-pydantic-13507-…`,
  **98,062 tokens** (in 35,393 / out 62,669 / reasoning 54,260), $0.085821. Max single completion hit the
  ceiling 13×; two runs crossed the $0.115 per-route cap.
- **Recommended bounded step (1.5×):** `LIVE_BUDGET_TOKENS=600000` (6.1× the worst measured run),
  `LIVE_AGENT_MAX_TOKENS=24576`; request timeout 600000 ms and revisions 2 unchanged. One full 24,576-token
  completion against the worst prompt actually sent (41,199 tokens) is **$0.0418509** at the coder's rate —
  under the $0.115 route cap; the per-route cap, not the token budget, bounds a run.
- **Caps unchanged.** Route cap `$0.115`; recorded pass caps `$3.10` and `$12.56`. With the ledger at
  `$0.91424475`: the `$3.10` cap has `$2.185755` headroom and **does not** cover the `$4.14` worst case;
  the `$12.56` cap has `$11.645755` headroom and **does**. The plan names `$12.56` as the cap that fits and
  never silently re-costs.
- **Cost:** modeled incremental `$0.206726` (measured average) / `$1.544773` (worst observed run);
  **maximum (ceiling)** `$4.14` = 18 tasks × 2 routes × $0.115.

## 5. Suites, CLI gates, artifact integrity

| Command | Result |
|---|---|
| `pnpm --filter @buildasaas/benchmark exec vitest run --maxWorkers=1 --minWorkers=1 --exclude src/self-test.test.ts` | **PASS — 497 passed, 11 skipped** (2 Docker-gated files); the 2 prior failures are gone |
| `pnpm --filter @buildasaas/benchmark typecheck` / `build` | PASS — exit 0 |
| `pnpm typecheck` | PASS — 52/52 tasks |
| `pnpm lint` | PASS — 0 problems |
| `node benchmark/dist/cli.js self-test` | PASS — 64 checks |
| `node scripts/verify-docs.mjs` | PASS |
| `node benchmark/semester/cost-estimate.mjs` | PASS — exit 0; ledger 82 runs / $0.91424475, 2 scopes, 0 unattributed |
| `node benchmark/semester/approval-packet.mjs` | PASS — state `decided`, exit 0 |
| `node benchmark/semester/restart-preflight.mjs` | PASS — exit 0; `$12.56` cap fits, `$3.10` does not |
| `node benchmark/semester/acceptance-image-verify.mjs` | PASS — exit 0 on `:2-f4f83541`; exit 1 on stale `:2` |
| Docker check replay of the 7 errata candidates (`ERRATA-DOCKER-CHECK-2026-11-26.json`) | PASS — 7/7 exit 0 in `python:3.11-slim` / the acceptance image |
| Docker scorer of the 5 Python candidates (`ERRATA-DOCKER-SCORE-2026-11-26.json`) | PASS — 5/5 `acceptance passed` via the real scorer + `DockerSandboxRunner` |

The seven candidates stay `unresolved` / `endToEnd: unverified`; no recorded result was edited. The check
replay is a real Docker run of the exact task-aware command; the scorer re-derives "acceptance passed"
from the recorded workspace. Neither is a new paid run: the scorer calls no model.

## Blockers (unchanged, none a hidden green claim)

1. The live restart is a separate supervisor decision: it spends money and the benchmark is paused. The
   plan fits the recorded `$12.56` cap with the current ledger headroom.
2. The two runs that crossed the `$0.115` per-route cap are a monetary constraint; a larger route cap
   would be needed, which is a separate owner decision this plan does not make.
3. The held-out/test campaign still needs the owner authorization equal to the freeze hash, the freeze
   marker and a separately recorded budget.
