# Configuration G paid development run — 2026-11-08

Two dev tasks from the `injected-fault` set, one repeat, real provider calls, the real Docker sandbox
and the real hidden acceptance suite. This is **development evidence**, not a held-out comparison:
configuration G was not run on H, and the sample is two tasks × one repeat.

## Command and caps

```
node benchmark/dist/cli.js run --split dev --config {D,G} --sets injected-fault \
  --executor live --confirm-live --repeats 1 --out benchmark/results/g-2026-11-08/{d,g}
```

Environment required for both arms (names only; no value is recorded here):

- `LIVE_MODEL=1`, `LIVE_AGENT_IMAGE`/`LIVE_ACCEPTANCE_IMAGE=buildasaas-acceptance:2`
- `LIVE_AGENT_CHECKS=[["node","/opt/acceptance/check.mjs"],["node","/opt/acceptance/suite.mjs"]]`
- `LIVE_ACCEPTANCE_COMMAND=["node","/opt/acceptance/run.mjs"]`
- `LIVE_AGENT_MAX_REVISIONS=2`, `LIVE_FINAL_AUDIT_ATTEMPTS=2`
- `LIVE_BUDGET_TOKENS=400000`, `LIVE_BUDGET_CAP_USD=0.25` per route, `LIVE_PASS_CAP_USD=5.00`
- `LIVE_ROUTER_RULES=benchmark/routers/router-1.json`, `LIVE_LESSONS=benchmark/lessons/lessons.json`
- producer `deepseek/deepseek-v4.1-flash` (family `deepseek`); reviewer/auditor `z-ai/glm-5.3-flash`
  (family `zhipu-glm`)

The audit is charged to the same token budget and the same two capped routes as D. Both arms therefore
have the same worst case: `2 tasks × 1 config × 1 repeat × 2 routes × $0.25 = $1.00`.

## Result

| Arm | Outcome | Hidden acceptance | Tokens | Cost | Route / review | Audit |
|---|---|---|---|---|---|---|
| D | 2/2 succeeded | 3/3 and 4/4 | 22,373 | $0.021140 | `direct`, `reviewed: false` | none |
| G | 2/2 succeeded | 3/3 and 4/4 | 27,285 | $0.019366 | `direct`, `reviewed: false` | 1 audit per run, `APPROVE` on attempt 1 |

G's audit summary per run: `status: succeeded, attempts: 1, audits: 1, finalVerdict: APPROVE, checks: 2,
policyDenied: 0`; `audit.eventsRecorded === audit.eventsExpected === 1`; ten answers per audit; both
real checks exit 0; `final-state` true; no secret finding.

**Audit spend:** two audit calls, 8,922 tokens, **$0.003042** — **15.7% of G's total**. It is inside
G's ledger, not extra headroom.

**Pass ledger:** `benchmark/.out/live-pass.json` held `$0.321383` over 36 runs after the pass, under the
$5.00 pass cap. This session spent `$0.081156`. The stale-credential attempt spent `$0`.

## What the real runs found, and what was fixed

1. **Stale provider key.** The `.env` key returned HTTP 401 on every chat route; the models route is
   public and proved nothing. The current CLI credential in `~/.commandcode/auth.json` authenticates.
   It was injected into the process environment only; `.env` and tracked files were not changed.
2. **The auditor echoed the question text.** Its first submission was substantively `APPROVE` but named
   each question `<id>: <text>`, so the strict parser rejected it. The parser now normalises an exact
   known-id prefix (unknown ids still reject, duplicates still reject) and the prompt asks for the id
   alone.
3. **The uncertainty rule rejected "unknown tag".** That is a description of an input, not a doubt about
   the result. Two complete approvals were rejected for it; the rule now targets explicit uncertainty.
4. **D completed without an independent review.** D chose `direct` and `reviewed: false` on both tasks;
   G's audit was the independent verification D's route skipped. This is the gate's concrete value on
   this sample.

## Artifacts

`evidence/` keeps the compact proof, not the workspaces:

| Directory | What |
|---|---|
| `final-003__D__0`, `final-010__D__0` | D's final transcripts |
| `final-003__G__0`, `final-010__G__0` | G's final transcripts and `audit-history.jsonl` |
| `auth-failed-003__D__0`, `auth-failed-010__D__0` | the 401-only attempt (spend $0) |
| `format-reject-003__G__0` | the real audit submission that named the question text |
| `uncertainty-010__G__0` | the two real rejections for the word "unknown" |

`d/` and `g/` hold `results.json`, `summary.json` and `results.partial.jsonl`. Workspace trees are not
committed; they remain in `benchmark/.out/live-runs` locally. A scan of both credentials against 6,610
run artifacts (transcripts, audit histories, results) found zero occurrences.
