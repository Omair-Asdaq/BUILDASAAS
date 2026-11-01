# Memory — layers, promotion, retrieval

The orchestrator governs memory: **what is remembered, where it is stored, how strongly it is
trusted, when it is promoted, when it becomes stale, and what each agent retrieves.** Only the
orchestrator writes; specialists return artifacts.

Implementation: `@buildasaas/memory` (`lifecycle.ts`, `retrieval.ts`, `governor.ts`,
`knowledge-store.ts`, `retrieval-cache.ts`) + migration `0009_memory_lifecycle`. The older flat
`memory`/`embedding` tables remain as the episodic projection; nothing there changed.

## 1. Layers and promotion stages

```
working ──► evidence ──► (global_candidate) ──► project_candidate ──► project_knowledge
                                                                          │
                                                       global_candidate ──┘
                                                                 │
                                                   global_knowledge (approval-gated)
external ──► relevance filter ──► project memory
```

`MemoryLayer = working | project | global | external`.
`KnowledgeStatus = evidence | project_candidate | project_knowledge | global_candidate | global_knowledge | superseded | deprecated`.

**Promotion advances one stage per call.** `governor.promote(item, target, signals)` evaluates the
stage you asked for and never escalates past it: requesting `global_candidate` can never return
`global_knowledge`, and requesting `global_knowledge` for a plain project item does not skip the
candidate stage.

- `evaluateProjectPromotion` — needs a project id, provenance, non-hypothetical scope, confidence
  ≥ 0.40, and at least one of {evidence, verified provenance, an independent observation}.
- `evaluateGlobalCandidate` — needs `project_knowledge`, `scope === 'reusable'`, `reproducible`.
- `evaluateGlobalKnowledge` — needs `status === 'global_candidate'` **plus** the strict bars
  (reproducible, ≥ 2 independent observations, ≥ 2 distinct projects **or** authoritative support,
  not contradicted by authority).
- **Global promotion is a sensitive action**: it raises a human approval through
  `@buildasaas/approvals` (`memory.global_promotion`). With no gate configured it is **denied by
  default** and the item stays a `global_candidate`.

## 2. Scope (Rule 5)

`KnowledgeScope = task | project | stack | environment | workload | reusable | hypothetical | deprecated`.
Scope is required on every persistent item (`assertScopeExplicit`), and `task`/`project` scopes are
refused for global promotion. Generalization is never implicit.

## 3. Provenance (Rule 6)

`Provenance = { source, date, projectId?, taskId?, files?, commits?, tests?, externalRef?, verificationStatus }`.
`why(item)` answers *"why does the builder believe this?"* from the row alone.

## 4. Failures, decisions, contradictions, obsolescence, maintenance

- **Rule 7** — `isMeaningfulFailure` discards transient noise (syntax errors, missing imports,
  `ECONNREFUSED`, `ETIMEDOUT`, …); anything revealing a constraint, bug, design flaw or risk is kept.
- **Rule 2** — `isWorthPersisting`: working memory persists only with an explicit
  `lastingValueReason`, or for `failure | decision | discovery | benchmark`.
- **Rules 8/9** — `FailureRecord` and `DecisionRecord` shapes; `DecisionRecord.status` keeps a
  project decision distinguishable from general advice.
- **Rule 10** — `reconcileContradiction` returns `refined-scope | revised-knowledge |
  competing-conditions | unresolved` with the conditions under which each side holds. Nothing is
  overwritten.
- **Rule 11** — `staleAfterDays` is scope-dependent (task 14 d, environment/workload 60 d, external
  90 d, stack 120 d, project 365 d, reusable 730 d); `isStale(item, now)`; `supersede` marks the old
  item `superseded` and preserves it.
- **Rule 12** — `maintain(items, now)` dedupes by `contentKey`, merges evidence, raises confidence on
  agreement, flags stale, keeps deprecated marked, and drops low-value working items. The objective
  is high-quality memory, not maximum memory.

## 5. External knowledge

External items live in the `external` layer with `externalRef.authority`/`version`.
`relevantToProject(item, { stack, components, constraints })` attaches a **summary + source** to
project memory rather than copying the document; `detectExternalChange(item, newVersion)` flags
affected project items for re-evaluation.

## 6. Retrieval

`buildRetrievalContext(request, corpus, now)` ranks by the nine-tier hierarchy, then confidence,
recency and feedback weight:

1 current task · 2 project constraints · 3 architecture/decisions · 4 verified project knowledge ·
5 current security · 6 verified global knowledge · 7 authoritative external · 8 older/weak ·
9 unverified hypotheses.

- **Staleness is evaluated at read time** (`isStale(item, now)`) *before* the positive tiers, so an
  aged item cannot keep ranking as verified/current knowledge. Explicit project **constraints are
  never demoted by age** — they are decisions.
- **Project overrides global** — `resolveOverrides` shadows a global item that shares a topic with a
  project constraint (global "A and B are viable" vs project "A is mandatory" → the constraint wins).
- **Negative knowledge is first-class** — failed approaches are returned in their own ranked section.
- **Project scope (R62)** — a retrieval read returns only rows that belong to the requested project or
  to everyone: `layer IN ('global','external')`, or `layer IN ('working','project')` **and**
  `project_id = $1`. With no project id only the shared layers are returned, so a read that forgot
  its project **fails closed** rather than leaking another product's knowledge. The predicate lives in
  `PostgresKnowledgeStore.scopedItems`; `allItems()` is the whole-corpus read kept for maintenance,
  while feedback fetches explicitly supplied IDs. `RetrievalRequest.projectId` and the retrieval-cache key both carry the project, so a
  cached context is never served across projects either. Migration `0014_knowledge_project_scope`;
  the reasoning is in `docs/adr/0011-retrieval-project-scope.md`.
- **Role profiles** — `coding | security | testing | research | default` set preferred tags, whether
  negative knowledge is included, and whether current external sources outrank internal ones.
- **Minimization** — dedupe by content key, then cap by `maxItems`/`maxChars`.

### Retrieval feedback (§3.10)

`applyRetrievalFeedback(records, outcome)` raises a retrieved item's `retrievalScore` when its lesson
is borne out and lowers it when repeatedly irrelevant, narrowing a broad scope when unused. Callers
must pass the IDs belonging to their own retrieval: `feedback(used, outcome, retrieved)` defaults
`retrieved` to `used` and does not keep a process-wide last-retrieval list. The agent path keeps its
own IDs and clears them after reporting. Repeated calls with the same explicit IDs can still reapply
feedback; callers own that lifecycle. IDs are trusted internal input, not a project-authorization
boundary, and concurrent updates to the same item are not established to be atomic.

## 7. Governor API

```ts
observe(input)                // working → evidence; persists only if worth it
evaluate(item, signals, to)   // pure decision, no mutation
promote(item, to, signals)    // applies; global_knowledge → approval gate
contradict(a, b, resolution)  // records, never overwrites
retrieve(request)             // project-scoped ranked + minimized (R62), logs one batch
feedback(used, outcome, retrieved = used) // adjusts only explicitly supplied IDs
maintain()                    // dedupe/merge/stale/drop
```

`MemoryGovernorStore` has an `InMemoryKnowledgeStore` (tests/dry runs) and a
`PostgresKnowledgeStore`. Its two reads differ in purpose: `scopedItems(projectId?)` is the
project-scoped read behind `retrieve` (fails closed with no project id), while `allItems()` returns the
whole corpus for `maintain`/`feedback`.

Two writes exist for a reason. `saveItem` writes the whole row (a new observation, a promotion, a
feedback update). `applyMaintenance` writes only the columns a sweep derives — `confidence`,
`evidence`, `stale`, `tags`, `failure`, `decision` — because `retrieval_score` and `scope` belong to
`feedback`. A sweep that re-saved its whole snapshot overwrote a feedback update that had landed after
the corpus read with the older value it had read (FA-045), so `maintain()` writes only the rows it
changed and only those columns; a row deleted since the read stays deleted.

## 8. Wiring

- **Orchestrator** (`packages/agent-runtime/src/orchestrator.ts`): optional `memory` +
  `projectId`. It retrieves context before a stage (attached to an object payload as `memory`),
  records the outcome as `discovery`/`failure` evidence, and feeds the review verdict back.
- **RunExecutor** (`packages/runtime/src/executor.ts`): optional `memory`; retrieves **once per run**
  and records a `memory.retrieved` (or `memory.retrieval_failed`) event.
- **Memory is advisory everywhere.** A retrieval or write failure is caught and never fails a stage
  or a run.

### App wiring

- `apps/orchestrator`: `buildMemoryGovernor({ pool?, approvals?, now? })` uses
  `PostgresKnowledgeStore` when a pool is given (else `InMemoryKnowledgeStore`), and
  `buildApprovalGate()` supplies the gate **without which global promotion is denied by design**.
  `buildExecutor` forwards `memory`; `buildAgentExecutor(..., { memory, projectId })` hands it to
  the orchestrator.
- `apps/orchestrator`: `buildEmbedder()` is the single place the embedding width is chosen — it uses
  `VECTOR_DIMS`, because `pgvector` stores `vector(1536)` and the store rejects any other width. The
  hash embedder is a **placeholder**, not semantics.
- **One retrieval owner per run:** the orchestrator retrieves per stage (role profile matters);
  `RunExecutor` retrieves only when no orchestrator is configured.
- **Maintenance** (`apps/worker/src/maintenance.ts`): `runMaintenance()` performs one pass and appends
  a `memory.maintained` event; `runScheduledMaintenance()` takes a Postgres **advisory lock** first
  and **skips** (never fails) when another worker holds it; `scheduleMaintenance(redisUrl)` registers
  the daily repeatable job.
- **Retention** (migration `0010_retention`): `maintain()` prunes `knowledge_retrieval_log` older
  than `retentionDays` (default 30). The hash-chained **event log is the audit trail and is never
  pruned** — telemetry is prunable, evidence is not.

## 9. Rule → code → test

| Rule | Function | Test |
|---|---|---|
| 1 experience is evidence | `newEvidenceItem` starts at `evidence` | `lifecycle.test.ts` "never starts above evidence" |
| 2 working ≠ persistent | `isWorthPersisting` | "drops routine observations and retains failures" |
| 3 project relevance | `evaluateProjectPromotion` | "blocks promotion without a project id, provenance or confidence" |
| 4 stronger evidence for global | `evaluateGlobalCandidate`, `evaluateGlobalKnowledge` | "makes a global candidate…", "never skips the candidate stage" |
| 5 preserve scope | `assertScopeExplicit` | "requires an explicit scope and refuses task/project scope for global" |
| 6 preserve provenance | `why` | "answers \"why?\" from the row alone" |
| 7 meaningful failures only | `isMeaningfulFailure` | "drops a transient-noise failure" |
| 8 failed approaches | `FailureRecord` | lifecycle failure-record cases |
| 9 decisions | `DecisionRecord` | lifecycle decision cases |
| 10 contradictions are evidence | `reconcileContradiction` | "records a contradiction without overwriting either side" |
| 11 obsolescence | `isStale`, `supersede`, read-time demotion | "demotes an aged item at read time, without waiting for maintenance" |
| 12 maintenance | `maintain` | "dedupe+merge; stale flagged; low-value dropped" |
| external | `relevantToProject`, `detectExternalChange` | lifecycle external cases |
| retrieval tiers | `buildRetrievalContext` | "ranks current task, constraints and decisions ahead of weaker knowledge" |
| project overrides global | `resolveOverrides` | "shadows a global item that shares a project constraint topic" |
| negative knowledge | `negativeKnowledge` | "retrieves failed approaches" |
| role profiles | `retrievalProfile` | profile cases |
| minimization | budget cap | "caps items and chars" |
| project scope (R62) | `scopedItems`, retrieval-cache key | "never serves one project knowledge to another", "fails closed: an unscoped read returns only global/external rows" |
| feedback | `applyRetrievalFeedback` | "does not decay a previous retrieval on a later feedback call" |
| global safeguard | approval gate | "requires approval to move a candidate to global knowledge", "…no approval gate is configured" |
| wiring | orchestrator/executor | agent-runtime "orchestrator memory wiring (G1)"; runtime "run executor memory wiring (G1)" |

## 10. Deviations from the original design (deliberate)

- **`topic` is required**, not `string | null`. Topic is what makes dedupe (Rule 12) and override
  resolution (§6) work, so an item without one cannot participate in either. The column is
  `topic text NOT NULL`.
- **A failed *project* promotion still moves the item to the `project` layer as
  `project_candidate`.** This is the explicit staging model — evidence becomes a candidate before it
  becomes knowledge — not an implicit side effect.
- **Global promotion is two explicit stages** (candidate, then knowledge), which is a behaviour
  change from the first implementation where a request for knowledge could jump straight through.
