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
}

export interface RetrievalFeedbackInput {
  success: boolean;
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

  constructor(options: MemoryGovernorOptions = {}) {
    this.store = options.store ?? new InMemoryKnowledgeStore();
    this.approvals = options.approvals;
    this.now = options.now ?? ((): number => Date.now());
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 300_000;
    this.retentionDays = options.retentionDays ?? 30;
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
    const context = buildRetrievalContext(request, await this.store.scopedItems(request.projectId), now);
    const served = [...context.items, ...context.negativeKnowledge];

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

  /** §3.10 — applies feedback only to IDs explicitly supplied for this outcome. */
  async feedback(
    used: readonly string[],
    outcome: RetrievalFeedbackInput,
    retrieved: readonly string[] = used,
  ): Promise<RetrievalUpdate[]> {
    // A governor can serve several runs at once. Only the caller knows which retrieval this outcome
    // belongs to, so never use mutable process-wide "last retrieval" state for feedback.
    const ids = new Set([...used, ...retrieved]);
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
    // Write only the rows this sweep changed. Re-saving every row would overwrite a concurrent
    // feedback update with the snapshot read before it — a lost update, observed when two gated
    // suites shared one database — and an unchanged row needs no write at all.
    const before = new Map(items.map((item) => [item.id, item]));
    for (const item of report.items) {
      if (before.get(item.id) !== item) {
        // Targeted columns, not the whole row: `retrieval_score` and `scope` are feedback's to write,
        // and a sweep's copy of them is a snapshot taken before that feedback (FA-045).
        await this.store.applyMaintenance(item);
      }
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
