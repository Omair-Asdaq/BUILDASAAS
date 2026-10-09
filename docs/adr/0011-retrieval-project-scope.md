# ADR 0011 — Knowledge retrieval is scoped to a project

Status: accepted.
Date: 2026-10-08.
Related: `docs/SYSTEM-RISKS.md` R62 and R21, `docs/MEMORY.md` §6, migration `0014_knowledge_project_scope`.

## Context

`project_id` was written to `knowledge_item` and even updated on conflict, but it appeared in no
`WHERE` clause anywhere. `PostgresKnowledgeStore.allItems()` was `SELECT … FROM knowledge_item ORDER BY
created_at ASC` with no predicate, and `MemoryGovernor.retrieve` ranked that unfiltered set — so a
statement learned while building one product was candidate context for every other product. The
retrieval cache compounded it: its key was `task | role | stack | components | constraints |
corpusFingerprint`, with no project, so one project's built context could be served to another. The
flat `memory` table had no `project_id` column at all, so its similarity and recency reads could not be
scoped even in principle.

This is the cross-project leakage class R21 names, and the opposite of the isolation a multi-tenant
memory layer implies: `projectId` governed *promotion* eligibility, never *retrieval* scope.

## Decision

**A project-scoped read returns only rows that belong to that project or to everyone.** The predicate
is expressed once, in SQL, in `PostgresKnowledgeStore.scopedItems(projectId?)`:

```
layer IN ('global','external')
  OR (layer IN ('working','project') AND project_id = $1)
```

- With no project id, only the first branch remains: **unscoped reads fail closed** to the shared
  layers. A read that forgot its project is served no other project's rows rather than all of them.
- A `project`/`working` row whose `project_id` is NULL belongs to no project, so no scoped caller
  ever receives it.
- `MemoryGovernor.retrieve` reads through `scopedItems(request.projectId)`; `RetrievalRequest` gained
  `projectId?: string`, the retrieval-cache key includes it, and both real call sites supply it
  (`RunRequest.productId` in the executor, the orchestrator's `projectId`).
- The flat `memory` table gains `project_id`; `search` and `recent` take an optional project id and
  conduct the same fail-closed scoping in SQL — a scoped read returns that project's rows, an
  unscoped read returns rows that belong to no project.

`allItems()` remains the whole-corpus read, and is now documented as what it is: the maintenance and
feedback read, not a path served to an agent. `maintain()` operates on the whole store by necessity —
scoping it to the shared layers would have made it delete every project row — so the invariant is
applied to the read path, not to bookkeeping. The embedding cache key is left as `model | text`: a
vector is a deterministic function of its input and carries no project knowledge, so scoping it would
partition a cache with nothing to partition. That is reasoning, not an oversight. The completion and
semantic caches are already scoped by `cacheScope`.

## Consequences

- A product's knowledge is no longer retrievable as another product's context. A gated suite writes
  two projects' items and a global item and asserts each project sees its own and the shared layer,
  that neither sees the other's, that a NULL-project row is invisible to a scoped caller, and that an
  unscoped read returns only `global`/`external`.
- The unscoped path is now a *safe* default rather than a leak: a caller that forgets the project
  silently loses recall instead of silently gaining another tenant's memory. Losing recall fails
  visibly in the retrieval log; leaking does not.
- Two call sites and two existing tests had to name a project explicitly — the tests were relying on
  the leak (an unscoped retrieval that happened to return the project's own row).
- `scopedItems` is executed per retrieval, so the corpus is filtered in the database rather than after
  the fact; `knowledge_item_project` and `memory_project` (migration `0014_knowledge_project_scope`)
  index the new predicates.

## Alternatives rejected

- **Filter in the application after an unscoped read.** It leaves the dangerous query in place: the
  next caller of `allItems()` — or the next read added beside it — leaks again, and the filter is a
  line someone can forget. The predicate belongs where the rows are selected.
- **Make everything global.** It removes the leak by removing the isolation: the multi-tenant
  boundary is the point of the layer, and every project's knowledge would then be everyone's.
- **Add a tenant id to every table and scope on it.** Correct in the long run and far larger than the
  defect: it changes the schema of tables the loop work does not touch, and the leak lives in the
  read path. The project id already exists on the rows that carry knowledge; it needed a predicate,
  not a new axis.
