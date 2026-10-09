import type { MemoryGovernor, RetrievalContext, RetrievalRole } from '@buildasaas/memory';
import type { TrustLabel } from '@buildasaas/shared-types';

import type { Verifier } from './adversarial.js';
import type { AgentMesh } from './mesh.js';
import type { Artifact } from './types.js';
import { verifyCandidate } from './verifier.js';

export interface ReviewerPolicy {
  criteria: string[];
  repeats: number;
  granularity: number;
  acceptThreshold: number;
}

export const DEFAULT_REVIEWER_POLICY: ReviewerPolicy = {
  criteria: ['specification', 'output', 'errors'],
  repeats: 4,
  granularity: 10,
  acceptThreshold: 0.6,
};

export interface StageSpec {
  id: string;
  capability: string;
  skillId: string;
  payload: unknown;
  to?: string;
  /** A claim, not a grant: the mesh substantiates it against its own provenance resolver. */
  trustLabel?: TrustLabel;
  provenanceId?: string;
  kind?: string;
}

export interface StageOutcome {
  stageId: string;
  producerId: string;
  reviewerId: string;
  score: number;
  accepted: boolean;
  /**
   * Whether the review came from a **different declared model family**. A same-family review is
   * refused (`accepted: false`) and named here, so a caller cannot mistake it for a passed review
   * (Phase 3b).
   */
  independent: boolean;
  /** Why the review reached its verdict — including "same-family, not independent". */
  reviewDetail: string;
  artifact: Artifact;
}

export interface ReviewResult {
  reviewerId: string;
  score: number;
  accepted: boolean;
  independent: boolean;
  detail: string;
}

export interface OrchestratorOptions {
  reviewerPolicy?: ReviewerPolicy;
  maxTokens?: number;
  /**
   * Layered memory (optional). The orchestrator is the only writer: it retrieves context before a
   * stage, observes the outcome, and feeds the review verdict back. Memory is advisory — a memory
   * failure never fails a stage.
   */
  memory?: MemoryGovernor;
  /** Project the run belongs to, recorded on observations so they can become project knowledge. */
  projectId?: string;
}

/**
 * The single Orchestrator: it overlooks the whole mesh. It decomposes goals, routes every task
 * (specialists cannot dispatch), commissions an independent reviewer for every artifact,
 * reconciles conflicts, and gates advancement.
 */
export class Orchestrator {
  readonly id: string;
  private readonly policy: ReviewerPolicy;
  private readonly maxTokens: number;
  private readonly memory: MemoryGovernor | undefined;
  private readonly projectId: string | undefined;
  private spent = 0;

  constructor(
    private readonly mesh: AgentMesh,
    private readonly verifier: Verifier,
    options: OrchestratorOptions = {},
  ) {
    this.id = mesh.orchestratorId;
    this.policy = options.reviewerPolicy ?? DEFAULT_REVIEWER_POLICY;
    this.maxTokens = options.maxTokens ?? Number.POSITIVE_INFINITY;
    this.memory = options.memory;
    this.projectId = options.projectId;
  }

  /** Decompose a goal into ordered stages (deterministic placeholder for a planner). */
  plan(goal: string): string[] {
    return goal
      .split(/\s*->\s*/)
      .map((stage) => stage.trim())
      .filter((stage) => stage.length > 0);
  }

  /** Route one stage to a specialist, then commission an independent review of the result. */
  async runStage(stage: StageSpec): Promise<StageOutcome> {
    const injected = await this.retrieveContext(stage);
    const { artifact, task } = await this.mesh.dispatch({
      from: this.id,
      capability: stage.capability,
      skillId: stage.skillId,
      payload: withRetrievalContext(stage.payload, injected?.context),
      ...(stage.to === undefined ? {} : { to: stage.to }),
      ...(stage.trustLabel === undefined ? {} : { trustLabel: stage.trustLabel }),
      ...(stage.provenanceId === undefined ? {} : { provenanceId: stage.provenanceId }),
      ...(stage.kind === undefined ? {} : { kind: stage.kind }),
    });
    this.charge(stage.payload);

    const review = await this.requestReview(artifact, task.to);
    await this.recordLearning(stage, task.to, review, injected?.servedIds ?? []);
    return {
      stageId: stage.id,
      producerId: task.to,
      reviewerId: review.reviewerId,
      score: review.score,
      accepted: review.accepted,
      independent: review.independent,
      reviewDetail: review.detail,
      artifact,
    };
  }

  /**
   * Only the orchestrator commissions reviews. The reviewer agent is dispatched as a mesh task (so it
   * appears in the run tree); if it does not return a score, the orchestrator falls back to its own
   * verifier.
   *
   * **Family difference is enforced, not assumed.** An independent reviewer (a different declared
   * family) is preferred. When none exists the best allowed reviewer is used and the review is
   * *refused* — never a pass — with the degradation recorded as "same-family, not independent". A
   * reviewer with no declared family cannot reach here: `register` refuses such a card.
   */
  async requestReview(artifact: Artifact, producerId: string): Promise<ReviewResult> {
    const candidate = this.mesh.reviewCandidateFor(producerId);
    if (candidate === undefined) {
      throw new Error(
        `orchestrator: no independent reviewer available for '${producerId}', and no same-family reviewer either`,
      );
    }
    if (!candidate.independent) {
      return {
        reviewerId: candidate.reviewer.id,
        score: 0,
        accepted: false,
        independent: false,
        detail: `same-family, not independent (family '${candidate.reviewer.modelFamily}')`,
      };
    }
    const reviewer = candidate.reviewer;

    let dispatched: number | undefined;
    try {
      const handoff = await this.mesh.dispatch({
        from: this.id,
        to: reviewer.id,
        skillId: 'review-artifact',
        kind: 'review',
        payload: { artifactId: artifact.id, kind: artifact.kind },
      });
      dispatched = extractScore(handoff.result);
    } catch {
      dispatched = undefined;
    }

    const score =
      dispatched ??
      (await verifyCandidate(this.verifier, artifact.id, {
        criteria: this.policy.criteria,
        repeats: this.policy.repeats,
        granularity: this.policy.granularity,
      }));
    return {
      reviewerId: reviewer.id,
      score,
      accepted: score >= this.policy.acceptThreshold,
      independent: true,
      detail: `independent review by '${reviewer.id}' (score ${score.toFixed(3)})`,
    };
  }

  /** Reconcile conflicting outputs — never a silent merge; the decision is recorded. */
  reconcile(candidates: readonly { id: string; score: number }[]): { decision: string; rationale: string } {
    if (candidates.length === 0) {
      throw new Error('orchestrator: nothing to reconcile');
    }
    const ranked = [...candidates].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    const winner = ranked[0];
    if (winner === undefined) {
      throw new Error('orchestrator: nothing to reconcile');
    }
    return {
      decision: winner.id,
      rationale: `highest verifier score (${winner.score.toFixed(3)}) among ${candidates.length} candidates`,
    };
  }

  /** Progress signal: halt a long stage when the verifier score stops improving. */
  progressHalted(scores: readonly number[]): boolean {
    if (scores.length < 2) {
      return false;
    }
    for (let i = 1; i < scores.length; i += 1) {
      if ((scores[i] ?? 0) > (scores[i - 1] ?? 0)) {
        return false;
      }
    }
    return true;
  }

  gate(outcomes: readonly StageOutcome[]): { advanced: boolean; reason: string } {
    const rejected = outcomes.filter((outcome) => !outcome.accepted);
    return rejected.length === 0
      ? { advanced: true, reason: 'all stages accepted' }
      : { advanced: false, reason: `${rejected.length} stage(s) failed review` };
  }

  spentTokens(): number {
    return this.spent;
  }

  private charge(payload: unknown): void {
    const size = JSON.stringify(payload ?? '').length;
    this.spent += Math.max(1, Math.ceil(size / 4));
    if (this.spent > this.maxTokens) {
      throw new Error(`orchestrator: token budget exceeded (${this.spent}/${this.maxTokens})`);
    }
  }

  /**
   * Advisory: a retrieval failure returns `undefined` rather than failing the stage. The served
   * knowledge ids are returned alongside the context so the outcome can reinforce exactly what the
   * stage was given — `feedback` matches on knowledge ids, not on mesh artifact ids.
   */
  private async retrieveContext(
    stage: StageSpec,
  ): Promise<{ context: RetrievalContext; servedIds: string[] } | undefined> {
    if (this.memory === undefined) {
      return undefined;
    }
    try {
      // R62 — the stage's context is scoped to the orchestrator's project; with no project id only
      // the shared layers are served.
      const context = await this.memory.retrieve({
        task: `${stage.capability}:${stage.id}`,
        role: retrievalRoleFor(stage.to),
        ...(this.projectId === undefined ? {} : { projectId: this.projectId }),
      });
      const servedIds = [...context.items, ...context.negativeKnowledge].map((entry) => entry.item.id);
      return { context, servedIds };
    } catch {
      return undefined;
    }
  }

  /**
   * Rule 1 — the stage outcome enters memory as evidence, never as established knowledge, and the
   * review verdict feeds retrieval weighting: an accepted stage reinforces the knowledge it was
   * given, a rejected stage decays it. Advisory: never fails a stage.
   */
  private async recordLearning(
    stage: StageSpec,
    producerId: string,
    review: ReviewResult,
    servedIds: readonly string[],
  ): Promise<void> {
    if (this.memory === undefined) {
      return;
    }
    const verdict = review.accepted ? 'accepted' : 'rejected';
    const at = new Date().toISOString();
    try {
      await this.memory.observe({
        kind: review.accepted ? 'discovery' : 'failure',
        // A non-independent review is recorded as such: the outcome is evidence about the reviewer's
        // reach, and a review that could not vouch for the work must not read as a plain rejection.
        statement:
          `stage '${stage.id}' was ${verdict} by ${review.reviewerId} (score ${review.score.toFixed(3)})` +
          (review.independent ? '' : ' — same-family, not independent'),
        topic: stage.capability,
        scope: review.accepted ? 'project' : 'task',
        ...(this.projectId === undefined ? {} : { projectId: this.projectId }),
        provenance: {
          source: producerId,
          date: at,
          taskId: stage.id,
          verificationStatus: review.accepted ? 'reproduced' : 'unverified',
        },
        at,
      });
      await this.memory.feedback(review.accepted ? servedIds : [], { success: review.accepted });
    } catch {
      // Memory is advisory; a failure here must not fail the run.
    }
  }
}

/** Maps a mesh agent id (`agent:backend`) to a retrieval profile. */
const RETRIEVAL_ROLE_BY_AGENT: Record<string, RetrievalRole> = {
  backend: 'coding',
  frontend: 'coding',
  database: 'coding',
  devops: 'coding',
  qa: 'testing',
  security: 'security',
  'red-team': 'security',
  research: 'research',
};

function retrievalRoleFor(agentId: string | undefined): RetrievalRole {
  if (agentId === undefined) {
    return 'default';
  }
  return RETRIEVAL_ROLE_BY_AGENT[agentId.replace(/^agent:/, '')] ?? 'default';
}

/** Attaches the retrieved context to an object payload; leaves anything else untouched. */
function withRetrievalContext(payload: unknown, context: RetrievalContext | undefined): unknown {
  if (context === undefined) {
    return payload;
  }
  if (context.items.length === 0 && context.negativeKnowledge.length === 0) {
    return payload;
  }
  const base =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : { payload };
  return { ...base, memory: context };
}

function extractScore(result: unknown): number | undefined {
  if (typeof result === 'object' && result !== null && 'score' in result) {
    const value: unknown = result.score;
    return typeof value === 'number' ? value : undefined;
  }
  return undefined;
}
