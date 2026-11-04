# Caching — completions, semantic, embeddings, retrieval + hit-rate KPI

Four caches reduce cost and latency. Every one is **bounded** (TTL + size) and none can change the
determinism guarantees of the system.

## 1. Completion cache (exact)

`packages/model-gateway/src/cache.ts`

- Key (`completionCacheKey(request, target)`) is the request **and the route target that answers it**:
  the request's `tier`, `prompt`, `system`, `maxTokens`, `temperature`, `seed`, `promptVersion` and
  **`cacheScope`**, plus the resolved provider and model. Because `promptVersion` is in the key, a
  prompt change can never reuse a stale completion; because the provider and the model are, a
  completion produced for one route is never served to a request whose route is another — and a
  fallback stores under the target that answered, so it cannot answer a different route's request
  either. The route is therefore resolved *before* the cache is consulted, and a request with no route
  is refused rather than served from cache.
- `TtlLruCache<V>` — TTL + LRU eviction, injectable `now`, `invalidate(predicate)`, `stats()`.
  `InMemoryCompletionCache` is a thin wrapper, so existing call sites are unchanged.
- **A non-positive `maxEntries`/`ttlMs` is a configuration error and throws** — a zero-sized cache
  would silently drop everything written to it.

### Scope isolation

`cacheScope` (default `'global'`, the mesh passes the product id) is part of the key, so a hit can
never cross scopes. Two projects must not receive each other's completions — this is a trust
boundary, not a tuning knob.

## 2. Semantic cache (prompt similarity)

`packages/model-gateway/src/semantic-cache.ts` — **off unless you pass one in.**

All gates must pass before a semantic hit:

1. `request.semanticEligible === true` (explicit opt-in);
2. `temperature === 0`, or a `seed` is set — with sampling, a near-duplicate prompt is a different
   distribution;
3. identical `tier`, `system`, `maxTokens`, `promptVersion`, `cacheScope`, **and the answering route**
   (`provider` + `model`). The route is part of the key for the same reason it is part of the exact
   cache's: two families are not interchangeable, so a near-duplicate prompt must not serve one model's
   answer to a request routed to another. Phase 3b closed this — before it, two routes could share a
   semantic hit.
4. cosine similarity ≥ `threshold` (default **0.97**).

Bounded by TTL (24 h) and **LRU** eviction (a looked-up entry survives; the least recently used one
is dropped).

### A semantic hit is NOT a replay boundary

`CompletionResult.cacheKind` is `'none' | 'exact' | 'semantic'` (and `cached` is derived from it).
Only `'exact'` is deterministic and replayable. Any replay or verification logic must treat
`'semantic'` as a fresh-but-cheaper generation, because the prompt differed.

`cosineSimilarity` returns `-1` (which can never clear a positive threshold) when the vectors are
not comparable — different dimensions, empty, or containing a non-finite component. Silently
comparing a prefix would let two different models' vectors produce a false hit.

## 3. Embedding cache

`packages/model-gateway/src/embedding-cache.ts`, wired into `gateway.embed()` ahead of the provider
loop. Key is `hash(model | text)`. No scope: a vector contains no cross-tenant answer and is
deterministic for a fixed model. Defaults: 5,000 entries / 7 days.

Hit rate is counted **once per logical `embed()` call**, not once per provider attempted.

## 4. Memory-retrieval cache

`packages/memory/src/retrieval-cache.ts` caches `buildRetrievalContext(request, corpus, now)` keyed
by `hash(task | role | projectId | stack | components | constraints | corpusFingerprint)`.

`corpusFingerprint` covers item count, the newest `lastVerifiedAt`, the largest `retrievalScore` and
status counts — so any promotion, supersede, contradiction or maintenance pass invalidates the
entry. This is what makes it safe against the only failure that matters: serving knowledge that was
just contradicted. `projectId` is in the key for the same trust reason it is in the exact cache's: a
context built for one project is never served to another (R62, `docs/adr/0011-retrieval-project-scope.md`).

## 5. Hit-rate KPI and alert

- `KPI.cacheHitRate` = `builder.cache.hit_rate`, plus `cacheCostSavedUsd`, `cacheSavedTokens`.
- `ModelCallEntry` carries `cacheKind`, `outcome`, `savedUsd`, `savedTokensIn/Out`; `CostLedger`
  exposes `hits()`, `misses()`, `hitRate()`, `savedUsd()`, `savedTokens()`. Savings are **additive**
  and are never folded into `totalUsd()`; a failed attempt is a spend record, so it is excluded from
  the hit rate but included in the spend.
- `gateway.cacheStats()` / `gateway.embeddingCacheStats()`.
- `checkCacheAlerts(stats, rules)` + `cacheHitRateRule(0.30, 'warning')` — fires when reuse collapses
  (e.g. a prompt/version change). `Alert.runId` is optional and omitted when unknown rather than
  emitted as an empty string.
- Span attributes: `cache.kind`, `cache.hit`, `cache.saved_usd`, `cache.similarity`.

## 6. Budget interaction

Budget is reserved only on a **miss**; a cache hit reserves and reconciles nothing, and records
`savedUsd` rather than `costUsd`.

A **per-route cost cap** (`ProviderCostCaps`, Phase 3b; keyed per route in Phase L1) bounds money
rather than volume: each route (`provider|model`) is accounted for separately, so one model's spend
cannot consume another model's headroom — not even when both sit behind one provider. The reservation
is an estimate taken before the call — every estimated token priced at the highest configured input,
output or cached-input rate for that exact model. Another model's rate is not a reliable bound, so a
configured cap refuses a route with no exact model price before calling it; the refusal is one
attempt's failure and the route's next target is tried. An uncapped route can still run without a
price and currently reports zero computed cost; do not treat that as evidence of a free call. The
estimate is not a provider billing guarantee. `TokenBudget`
still applies, and now has a `release`: every attempt settles its own reservation.

Three rules follow from "a call is charged for what the provider actually used" (`docs/adr/0014-real-provider-gateway.md`):

- **Reasoning tokens count, and they are recorded on their own.** `usage.completion_tokens_details.reasoning_tokens`
  is added to `tokensOut`, so the result, the ledger, the budget and the cap all include them. Because
  adding them there makes them otherwise invisible, the same number is carried separately —
  `CompletionResult.reasoningTokens`, `ModelCallEntry.reasoningTokens` and the benchmark record's
  `efficiency.reasoningTokens`, summed over a run — and it is `null`, never `0`, when the provider
  reported no breakdown. An absent breakdown and a reported zero are two different facts.
- **A bounded retry is never free.** A `429` or a `5xx` is retried up to `RetryPolicy.maxAttempts`
  (default 3) with exponential backoff. An attempt that failed *after* the provider answered is
  charged for the usage it reported and recorded in the ledger with `outcome: 'failed'`; an attempt
  that never reached the provider returns its reservation.
- **A malformed body is a failed step, not a retry.** `ProviderError.malformed` is never retried.

## 7. Defaults

| Knob | Default |
|---|---|
| completion cache | 1,000 entries / 24 h |
| `cacheScope` | `'global'` |
| semantic cache | disabled (opt-in per request) |
| semantic threshold | 0.97 |
| embedding cache | 5,000 entries / 7 d |
| retrieval cache | 15 min **or** corpus-fingerprint change |
| per-route cost cap | off (`MODEL_COST_CAP_USD` unset) |
| retry policy | 3 attempts, 250 ms base backoff |
| `cacheHitRateRule` | `< 0.30` → warning |

## 8. Tests

`cache.test.ts` (TTL/LRU/invalidate/scope-in-key/config validation), `semantic-cache.test.ts`
(gates, dimensionality, LRU+TTL, replay-boundary rule), `embedding-cache.test.ts` (per-logical-call
accounting), `retrieval-cache.test.ts` (corpus-change invalidation), `alerts.test.ts`
(`cacheHitRateRule`, no empty `runId`), and the gateway's hit-rate/savings/budget cases plus the
per-route cap, reasoning-token and retry cases (`security.test.ts` covers `TokenBudget.release`) in
`index.test.ts`.

## 9. Non-goals

No Redis/persistent cache yet. `TtlLruCache` and `EmbeddingCache` are interfaces, so a Redis-backed
implementation can drop in without touching the gateway.

## 10. App wiring and configuration

`apps/orchestrator/src/config.ts` reads the model configuration (`MODEL_API_KEY`,
`MODEL_BASE_URL`, `MODEL_NAME`, `MODEL_PROVIDER`) and **fails fast** rather than starting a run that
cannot call a provider; `gateway.ts` builds the gateway with all three caches behind the
SSRF-guarded transport. `buildGateway(config, options)` takes configuration as a parameter — only
`loadModelConfig` touches `process.env` — so it is callable from tests.

The default model transport rejects URL credentials and disallowed schemes/hosts, checks DNS answers
at the socket lookup and returns those same checked answers to the connector, and does not follow HTTP
redirects. Configure the provider's final URL directly. `allowInsecureLocalhost` is an explicit
development exception, not a production isolation mechanism. The default research fetcher also
checks the DNS answers supplied to its socket, and rechecks policy after that lookup. Custom transports
or fetch implementations can bypass these checks, and the address classifier is not a complete
network firewall.

Environment knobs (declared in `turbo.json` `globalEnv`, so Turbo cannot serve stale results when
they change):

| Variable | Meaning | Default |
|---|---|---|
| `CACHE_MAX_ENTRIES` | exact-cache size bound | 1000 |
| `CACHE_TTL_MS` | exact-cache TTL | 24 h |
| `SEMANTIC_CACHE_ENABLED` | enable the semantic cache | off |
| `SEMANTIC_THRESHOLD` | similarity floor for a semantic hit | 0.97 |
| `MEMORY_RETENTION_DAYS` | retrieval-log retention (`docs/MEMORY.md`) | 30 |
| `MODEL_COST_CAP_USD` | estimated USD cap per route (`provider|model`) within each worker process | off |

The cap is not shared among workers. Open durable holds are reapplied at worker startup, but settled
spend is not restored, so restarting can restore headroom. Estimates and configured prices do not enforce
a provider billing limit. See FA-054 in the final audit defect register.

`apps/orchestrator/src/workers.ts` builds the per-role workers. Role prompts are registered in the
`PromptRegistry`, so the prompt's content hash is the request's `promptVersion` — which is in the
cache key, so **rewriting a role prompt can never reuse a stale completion** (asserted in
`workers.test.ts`). Payloads are fenced as data and carry the agent-to-agent guard.
