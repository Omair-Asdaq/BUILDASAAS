# Plan revisions — approve, revise, edit-plan, deny (2026-12-05)

Three live runs against the host stack (`pnpm start`, real provider, real sandbox), proving the plan gate's
four outcomes. Every figure here is read from the run's own `GET /api/runs/:id/events` and its
`artifacts.jsonl`; nothing is inferred.

The point of the work: a human could only **approve** or **deny** a plan, and both were dead ends — `edited`
was in the vocabulary but no decision body could produce it. Now `revise` sends feedback back to the planner
within a budget, and `edit-plan` makes the operator's text the plan with **no planner call at all**.

## Summary

| # | Run id | Decision | Planner calls | Outcome | Cost |
|---|---|---|---|---|---|
| 1 | `run-planrev-1796455374335` | `revise` (once) | **2** | `succeeded` | $0.0058162 |
| 2 | `run-planrev-1796455739353` | `edit-plan` | **1** | `succeeded` | $0.0029574 |
| 3 | `run-planrev-1796455858496` | `denied` | 1 | `unresolved`, `clarification-declined` | $0 |

Planner calls are counted from the run's `model.usage` events whose `specialist` is `planner`. That is the
gateway's own record of a completed model call, not the path's opinion of how many it made.

The brief is the console's own slugify example (`apps/control-ui/src/pages/NewBuild.tsx:22`), verbatim — the
brief that already raises open questions and produced the earlier `run-slugify-1796400154277`.

## 1. `revise` — the planner is called a second time, with the feedback

Run `run-planrev-1796455374335`, approval `4c45ccfa-475a-45e8-9ad3-effca231dc03`.

The gate was raised after **one** planner call (seq 8163) with three open questions. The decision:

```
POST /api/approvals/4c45ccfa-475a-45e8-9ad3-effca231dc03/decision  → 200
{ "outcome": "revise",
  "rationale": "the plan never states the empty-string case, and its last step asks the agent to run the tests itself instead of leaving that to the test stage",
  "feedback": "Add an explicit acceptance criterion that slugify('') returns '', and add a test case for it to the slugify.test.js step. Remove the final step that runs the tests: the test stage runs them, not the plan." }
```

Stored row: `outcome: "revise"`, `feedback` present, `latencyMs: 68988`.

The events, in order:

| seq | type | what it records |
|---|---|---|
| 8163 | `model.usage` | planner, **call 1** |
| 8164 | `approval.raised` | `agent_path.clarification`, 3 open questions |
| 8165 | `approval.decided` | `outcome=revise`, `decision=revise` |
| 8166 | `agent_path.revised` | `revision: 1`, the feedback verbatim, `previousPlan` = plan A |
| 8167 | `model.usage` | planner, **call 2** — the re-plan |
| 8168 | `agent_path.replanned` | `revision: 1`, the new plan |
| 8169 | `stage.succeeded` | `plan`, detail = the new plan |
| 8170–8176 | | code, test, review, `run.finished` → `succeeded` |

**The revision was honoured, not merely recorded.** Plan A had these steps:

```
3. Create slugify.test.js using node:test ... covering lowercasing, space/punctuation runs, trimming, and a mixed example.
4. Run the test suite with node --test and confirm all cases pass.
```

The re-plan (seq 8168) has:

```
3. Create slugify.test.js ... covering lowercasing, space/punctuation runs, trimming, a mixed example, and slugify('') returning ''.
```

…and step 4 is gone. It also gained the acceptance criterion `slugify('') returns ''`. The run then went on to
`succeeded`.

## 2. `edit-plan` — zero further planner calls, and the coder builds from the operator's text

Run `run-planrev-1796455739353`, approval `b05361d9-a561-40a5-9234-b3423b43d693`.

The gate was raised after **one** planner call (seq 8187). The decision, with a distinctive marker in the plan
text so its path can be followed:

```
POST /api/approvals/b05361d9-a561-40a5-9234-b3423b43d693/decision  → 200
{ "outcome": "edit-plan",
  "rationale": "I am writing the plan myself: the operator's text is authoritative for this run, so the planner is not asked again",
  "plan": "AUTHORED-BY-OPERATOR-PLAN-MARKER\n\n…" }
```

Stored row: `outcome: "edited"` (the pre-existing vocabulary the governance counters read), `planText` present.

| seq | type | what it records |
|---|---|---|
| 8187 | `model.usage` | planner, **call 1** |
| 8188 | `agent_path.plan-proposed` | the plan, **before** the gate waits |
| 8189 | `approval.raised` | `agent_path.clarification`, 3 open questions |
| 8190 | `approval.decided` | `outcome=edited`, `decision=edit-plan` |
| 8191 | `agent_path.plan-edited` | the operator's plan and `revisions: 0` |
| 8192 | `stage.succeeded` | `plan`, detail = **the operator's text, verbatim** |
| 8193 | `model.usage` | coder |
| 8194–8198 | | code, test, review, `run.finished` → `succeeded` |

### The three things this leg has to show

**No further planner call.** `model.usage` events with `specialist: planner` for this run: **1**. The only
model calls after the decision are the coder's (seq 8193) and the test stage's checks. The planner was not
consulted again.

**`authoredBy: 'human'` on the plan artifact.** From the run's `artifacts.jsonl`:

```json
{"kind":"plan","v":1,"typed":false,"authoredBy":"human","revisions":0,
 "specHash":"96d5ebc00ef4fd329ebb9ae1fc028ab39d8597fd9570d8ba9d254fb9d06e214d",
 "text":"AUTHORED-BY-OPERATOR-PLAN-MARKER\n\nConventions:…"}
```

`typed: false` because nothing was read out of the text as a shape — there was no planner reply to parse.
`authoredBy: 'human'` is the flag a later reader uses to know the consistency guarantee changed: this plan was
**not** checked against the specification by a model, which is the whole point of the option.

**The coder's prompt carried the operator's text.** Two independent proofs:

- The build artifact's `upstream` is the hash of the plan it followed:
  `93aec2d3b33307d4c43cb6ce6eb146ce479331cb97bd36bd8403df633c695a99`. Recomputing `artifactHash` over the
  **human-authored** plan artifact yields exactly that value — so the build followed the human plan, not
  plan A.
- The generated `workspace/slugify.test.js` has five cases, including `assert.equal(slugify(''), '')` — the
  empty-string case **the operator's plan demanded**. The planner's plan A never mentioned it.

### A bug these runs found, and the fix

The first edit-plan attempt (`run-planrev-1796455497855`) ended the run **`unresolved`** with
`clarification-declined`. The cause was real and would have shipped: the API stores an `edit-plan` decision as
`edited`, so the runtime gate's `case 'edit-plan'` never matched the stored row, fell through to its default,
and treated the operator's plan as a denial. Fixed in `7828cd9` by matching `edited` as well — the stored
form is what arrives, and `planText` is what says it is a plan.

The same pass found the second gap: the plan only reached the events through `stage.succeeded`, and the plan
stage does not succeed until the gate closes — so the Plan tab had nothing to show while the decision was
pending, which is exactly when the text must be editable. `agent_path.plan-proposed` (seq 8188 above) now
carries it before the gate waits.

This run is kept in the record rather than deleted: it is the reason the other two work.

## 3. `denied` — unchanged

Run `run-planrev-1796455858496`, approval `7c476d7c-e8e9-45a2-9e83-139867e6c445`, denominator
`"Slice 6 leg 3: the gate is rejected unchanged."`

| seq | type |
|---|---|
| 8199 | `run.started` |
| 8200 | `model.usage` (planner, 1) |
| 8201 | `agent_path.plan-proposed` |
| 8202 | `approval.raised` |
| 8203 | `approval.decided` (`denied`) |
| 8204 | `orchestration.outcome` — `stopReason: "clarification-declined"`, `outcome: "unresolved"` |
| 8205 | `stage.unresolved` — `plan` |
| 8206 | `run.finished` — `status: "unresolved"` |

Run status `unresolved`, `stopReason: clarification-declined`, exactly as before the two new outcomes existed.
One planner call: a denial does not re-plan.

## What is *not* claimed here

- **Revision exhaustion was not exercised live.** The unit test covers it (`maxPlanRevisions: 0` ⇒
  `unresolved` with `stopReason: plan-revision-exhausted`, zero loop-backs), and the counting test covers the
  in-budget case, but no live run looped back until the budget ran out — that needs at least two live
  re-plans and the budget was deliberately left at its default. The behaviour is proved at the seam, not on
  the wire.
- **The Console was not driven through a browser.** The buttons and the Plan tab are covered by
  `apps/control-ui` tests (`NODE_ENV=test pnpm --filter @buildasaas/control-ui test`, 47 passing), and every
  event the tab reads is the one recorded above. The UI itself was not clicked.

## Reproduction

```powershell
pnpm build                                            # 27/27 packages
node scripts/run-stack.mjs --no-build                 # API :8787 + worker, agent path registered
# then, with the printed API_TOKEN:
#   POST /api/runs                            {kind:"build", productId, stages: agentPathStages(brief)}
#   GET  /api/runs/:id/approvals              → the approval id
#   POST /api/approvals/:id/decision          {outcome:"revise"|"edit-plan"|"denied", …}
#   GET  /api/runs/:id/events                 → every event above
```
