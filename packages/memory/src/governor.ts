import { createHash, randomUUID } from 'node:crypto';

import type { ApprovalGate } from '@buildasaas/approvals';

import {
  assertScopeExplicit,
  contentHash,
  evaluateGlobalCandidate,
  evaluateGlobalKnowledge,
  evaluateProjectPromotion,
  isMeaningfulFailure,
  isWorthPersisting,
  maintain,
  newEvidenceItem,
  reconcileContradiction,
  why,
} from './lifecycle.js';
import type {
  Contradiction,
  KnowledgeItem,
  KnowledgeStatus,
  MaintenanceReport,
  MemoryLayer,
  Observation,
  PromotionResult,
  PromotionSignals,
  ReconcileInput,
} from './lifecycle.js';
import { InMemoryKnowledgeStore } from './knowledge-store.js';
import type { MemoryGovernorStore } from './knowledge-store.js';
import { applyRetrievalFeedback, buildRetrievalContext } from './retrieval.js';
import type { RetrievalContext, RetrievalRequest, RetrievalUpdate } from './retrieval.js';
import type { RetrievalEmbedder } from './types.js';

export interface MemoryGovernorOptions {
  store?: MemoryGovernorStore;
  /**
   * Required for global promotion: a bad global rule propagates to every project, so it is a
   * sensitive action routed through human approval. Without a gate, promotion is denied by default.
   */
  approvals?: ApprovalGate;
  now?: () => number;
  approvalTimeoutMs?: number;
  /** Retrieval-log retention window in days (Rule 12). Defaults to 30. */
  retentionDays?: number;
  /**
   * When present, retrieval embeds the task and ranks with the stored item vectors (the store must
   * expose `vectorsFor`). Absent, ranking is the lexical default. A failure degrades to lexical; it
   * never fails a retrieval.
   */
  embedder?: RetrievalEmbedder;
  /** Bound on the one embedding call a retrieval makes. Defaults to 5 s, not the model timeout. */
  embedTimeoutMs?: number;
  /** Observes a degradation (reason only — never item text or a credential). */
  onRetrievalDegraded?: (reason: string) => void;
}

export interface RetrievalFeedbackInput {
  success: boolean;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new Error(`vector width mismatch (${String(a.length)} vs ${String(b.length)})`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`embedding timed out after ${String(timeoutMs)}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * The orchestrator's seat: the single writer for layered memory. Specialists return artifacts;
 * only the orchestrator observes, promotes, reconciles and maintains (§3.11).
 *
 * `evaluate` is a pure decision; the mutating methods persist through the {@link MemoryGovernorStore}
 * (async, to match the repo's Postgres-first storage ports).
 */
export class MemoryGovernor {
  private readonly store: MemoryGovernorStore;
  private readonly approvals: ApprovalGate | undefined;
  private readonly now: () => number;
  private readonly approvalTimeoutMs: number;
  private readonly retentionDays: number;
  private readonly embedder: RetrievalEmbedder | undefined;
  private readonly embedTimeoutMs: number;
  private readonly onRetrievalDegraded: ((reason: string) => void) | undefined;
  private lastRetrieved: string[] = [];

  constructor(options: MemoryGovernorOptions = {}) {
    this.store = options.store ?? new InMemoryKnowledgeStore();
    this.approvals = options.approvals;
    this.now = options.now ?? ((): number => Date.now());
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 300_000;
    this.retentionDays = options.retentionDays ?? 30;
    this.embedder = options.embedder;
    this.embedTimeoutMs = options.embedTimeoutMs ?? 5_000;
    this.onRetrievalDegraded = options.onRetrievalDegraded;
  }

  /** Rule 1 — agent experience enters as `evidence`; persists only when worth it (Rule 2 / Rule 7). */
  async observe(input: Observation): Promise<KnowledgeItem> {
    assertScopeExplicit(input.scope);
    const item = newEvidenceItem(input, randomUUID());
    const meaningful = input.kind !== 'failure' || isMeaningfulFailure(input.statement);
    if (meaningful && isWorthPersisting(input)) {
      await this.store.saveItem(item);
    }
    return item;
  }

  /**
   * Pure promotion decision, no mutation. The evaluation depends on which stage is requested, so a
   * request for `global_candidate` can never be answered with `global_knowledge` (B1).
   */
  evaluate(item: KnowledgeItem, signals: PromotionSignals, target: KnowledgeStatus): PromotionResult {
    if (target === 'global_candidate') {
      return evaluateGlobalCandidate(item, signals);
    }
    if (target === 'global_knowledge') {
      return evaluateGlobalKnowledge(item, signals);
    }
    return evaluateProjectPromotion(item, signals);
  }

  /** Applies a promotion; a global promotion must clear the approval gate first. */
  async promote(item: KnowledgeItem, target: KnowledgeStatus, signals: PromotionSignals): Promise<KnowledgeItem> {
    const result = this.evaluate(item, signals, target);
    if (!result.promote) {
      return this.applyStatus(item, result.target);
    }
    if (result.target === 'global_knowledge') {
      const approved = await this.requestGlobalApproval(item);
      return this.applyStatus(item, approved ? 'global_knowledge' : 'global_candidate');
    }
    return this.applyStatus(item, result.target);
  }

  /** Rule 10 — records a contradiction; neither side is overwritten. */
  async contradict(a: KnowledgeItem, b: KnowledgeItem, input: ReconcileInput): Promise<Contradiction> {
    const contradiction = reconcileContradiction(a, b, { ...input, id: input.id ?? randomUUID() });
    await this.store.saveContradiction(contradiction);
    return contradiction;
  }

  /** §3.9 — builds a ranked, minimized retrieval context and logs what was served. */
  async retrieve(request: RetrievalRequest): Promise<RetrievalContext> {
    const now = this.now();
    // R62 — retrieval reads through the project-scoped path, never the whole corpus.
    const corpus = await this.store.scopedItems(request.projectId);
    const store = this.store;
    const vectorsFor =
      store.vectorsFor === undefined
        ? undefined
        : (ids: readonly string[], model: string, dimensions?: number) =>
            store.vectorsFor!(ids, model, dimensions);
    let context: RetrievalContext;
    if (this.embedder !== undefined && vectorsFor !== undefined) {
      try {
        const taskVector = await withTimeout(
          this.embedder.embed(request.task),
          this.embedTimeoutMs,
        );
        if (
          taskVector.length !== this.embedder.dimensions ||
          taskVector.some((value) => !Number.isFinite(value))
        ) {
          throw new Error(
            `embedder returned ${String(taskVector.length)} dims, expected ${String(this.embedder.dimensions)}`,
          );
        }
        const vectors = await vectorsFor(
          corpus.map((item) => item.id),
          this.embedder.model,
          this.embedder.dimensions,
        );
        context = buildRetrievalContext(request, corpus, now, {
          cosine: (item) => {
            const vector = vectors.get(item.id);
            return vector === undefined ? undefined : cosineSimilarity(taskVector, vector);
          },
        });
      } catch (error) {
        this.onRetrievalDegraded?.(
          `semantic retrieval degraded to lexical: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
        context = buildRetrievalContext(request, corpus, now);
      }
    } else {
      context = buildRetrievalContext(request, corpus, now);
    }
    const served = [...context.items, ...context.negativeKnowledge];
    this.lastRetrieved = served.map((entry) => entry.item.id);

    const taskHash = createHash('sha256').update(request.task).digest('hex');
    const at = new Date(now).toISOString();
    await this.store.logRetrievalBatch(
      served.map((entry) => ({
        id: randomUUID(),
        taskHash,
        itemId: entry.item.id,
        role: context.profile.role,
        tier: entry.tier,
        outcome: 'retrieved',
        at,
      })),
    );
    return context;
  }

  /** §3.10 — applies feedback to the most recently retrieved items (plus those the caller names). */
  async feedback(used: readonly string[], outcome: RetrievalFeedbackInput): Promise<RetrievalUpdate[]> {
    const ids = new Set([...used, ...this.lastRetrieved]);
    // Consume the retrieval set: a later, unrelated feedback call must not decay these items again.
    this.lastRetrieved = [];
    // Fetch only the named items (one round-trip), rather than reading the whole corpus and filtering
    // it in memory — the corpus grows without bound and feedback names at most a retrieval's worth.
    const records = await this.store.getItems([...ids]);
    const updates = applyRetrievalFeedback(records, { usedItemIds: used, success: outcome.success });
    for (const update of updates) {
      const item = records.find((entry) => entry.id === update.itemId);
      if (item === undefined) {
        continue;
      }
      await this.store.saveItem({
        ...item,
        retrievalScore: update.retrievalScore,
        ...(update.scope === undefined ? {} : { scope: update.scope }),
      });
    }
    return updates;
  }

  /** Rule 12 — dedupe/merge, mark stale, drop low-value working items. */
  async maintain(): Promise<MaintenanceReport> {
    const items = await this.store.allItems();
    const report = maintain(items, this.now());
    const kept = new Set(report.items.map((item) => item.id));
    for (const item of items) {
      if (!kept.has(item.id)) {
        await this.store.deleteItem(item.id);
      }
    }
    for (const item of report.items) {
      await this.store.saveItem(item);
    }
    // Rule 12 — prune operational telemetry. The hash-chained event log is the audit trail and is
    // deliberately never pruned.
    const pruned = await this.store.pruneRetrievalLog(this.retentionDays, this.now());
    return { ...report, pruned };
  }

  private async applyStatus(item: KnowledgeItem, status: KnowledgeStatus): Promise<KnowledgeItem> {
    const layer: MemoryLayer =
      status === 'project_candidate' || status === 'project_knowledge'
        ? 'project'
        : status === 'global_candidate' || status === 'global_knowledge'
          ? 'global'
          : item.layer;
    const verified = status === 'project_knowledge' || status === 'global_knowledge';
    // A promotion changes the layer, and the content hash is over `layer | topic | statement` — so it
    // must be recomputed here, or the stored row's hash would still describe its pre-promotion layer.
    const updated: KnowledgeItem = {
      ...item,
      status,
      layer,
      lastVerifiedAt: verified ? new Date(this.now()).toISOString() : item.lastVerifiedAt,
      contentHash: contentHash({ layer, topic: item.topic, statement: item.statement }),
    };
    await this.store.saveItem(updated);
    return updated;
  }

  private async requestGlobalApproval(item: KnowledgeItem): Promise<boolean> {
    if (this.approvals === undefined) {
      return false;
    }
    const result = await this.approvals.raise({
      runId: item.provenance.taskId ?? 'memory-governor',
      stageId: 'memory:global-promotion',
      gateKey: 'memory.global_promotion',
      operations: [`promote ${item.id} to global knowledge (topic: ${item.topic})`],
      evidence: [why(item)],
      timeoutMs: this.approvalTimeoutMs,
    });
    return result.record.outcome === 'approved' || result.record.outcome === 'edited';
  }
}
